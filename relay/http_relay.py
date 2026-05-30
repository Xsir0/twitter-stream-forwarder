#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

SYNC_CAPTURE_COMMAND_GRACE_SEC = 35


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace('+00:00', 'Z')


def normalize_base_path(value: str) -> str:
    trimmed = (value or '/bridge').strip()
    if not trimmed.startswith('/'):
        trimmed = f'/{trimmed}'
    return trimmed.rstrip('/') or '/bridge'


class RelayStore:
    def __init__(self, state_file: Path, base_path: str) -> None:
        self.state_file = state_file
        self.base_path = normalize_base_path(base_path)
        self._lock = threading.RLock()
        self._condition = threading.Condition(self._lock)
        self._state: dict[str, Any] = {
            'version': 1,
            'basePath': self.base_path,
            'lastSyncAt': None,
            'captureJob': None,
            'bridge': None,
            'stats': None,
            'tweets': {},
            'commands': [],
        }
        self._load()

    def _load(self) -> None:
        if not self.state_file.exists():
            return
        try:
            loaded = json.loads(self.state_file.read_text(encoding='utf-8'))
        except Exception:
            return
        if isinstance(loaded, dict):
            self._state.update(loaded)
            self._state.setdefault('tweets', {})
            self._state.setdefault('commands', [])

    def _persist(self) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(
            json.dumps(self._state, ensure_ascii=False, indent=2),
            encoding='utf-8',
        )

    def _trim_commands(self) -> None:
        commands = self._state.get('commands', [])
        if len(commands) > 200:
            self._state['commands'] = commands[-200:]

    def _tweet_key(self, tweet: dict[str, Any]) -> str:
        tweet_id = str(tweet.get('tweetId') or '').strip()
        if tweet_id:
            return tweet_id
        permalink = str(tweet.get('permalink') or '').strip()
        if permalink:
            return permalink
        return f"anon:{tweet.get('capturedAt') or utc_now_iso()}"

    def _normalize_surface(self, tweet: dict[str, Any]) -> str | None:
        surface = tweet.get('surface')
        if isinstance(surface, str) and surface.strip():
            return surface.strip()
        context = tweet.get('context')
        if isinstance(context, dict):
            context_surface = context.get('surface')
            if isinstance(context_surface, str) and context_surface.strip():
                return context_surface.strip()
            page_url = context.get('pageUrl')
            if isinstance(page_url, str):
                if '/i/bookmarks' in page_url:
                    return 'bookmarks'
                if '/home' in page_url:
                    return 'home'
        return None

    def update_sync(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            synced_at = payload.get('syncedAt') if isinstance(payload.get('syncedAt'), str) else utc_now_iso()
            tweets = payload.get('recentTweets') if isinstance(payload.get('recentTweets'), list) else []
            merged_count = 0

            for raw_tweet in tweets:
                if not isinstance(raw_tweet, dict):
                    continue
                tweet = dict(raw_tweet)
                surface = self._normalize_surface(tweet)
                if surface:
                    tweet['surface'] = surface
                tweet['lastSyncedAt'] = synced_at
                key = self._tweet_key(tweet)
                existing = self._state['tweets'].get(key)
                if isinstance(existing, dict):
                    existing.update(tweet)
                    self._state['tweets'][key] = existing
                else:
                    self._state['tweets'][key] = tweet
                merged_count += 1

            self._state['lastSyncAt'] = synced_at
            self._state['captureJob'] = payload.get('captureJob')
            self._state['bridge'] = payload.get('bridge')
            self._state['stats'] = payload.get('stats')
            self._persist()
            self._condition.notify_all()
            return {
                'ok': True,
                'mergedTweets': merged_count,
                'lastSyncAt': synced_at,
                'storedTweetCount': len(self._state['tweets']),
            }

    def queue_command(self, command_type: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            command = {
                'id': f"cmd-{int(time.time() * 1000)}-{len(self._state['commands']) + 1}",
                'type': command_type,
                'status': 'pending',
                'createdAt': utc_now_iso(),
                'updatedAt': utc_now_iso(),
                **payload,
            }
            self._state['commands'].append(command)
            self._trim_commands()
            self._persist()
            self._condition.notify_all()
            return dict(command)

    def next_command(self) -> dict[str, Any] | None:
        with self._lock:
            now = time.time()
            for command in reversed(self._state['commands']):
                status = command.get('status')
                dispatched_at = command.get('dispatchedAtEpoch')
                if status == 'pending' or (
                    status == 'dispatched'
                    and isinstance(dispatched_at, (int, float))
                    and now - dispatched_at >= 10
                ):
                    command['status'] = 'dispatched'
                    command['updatedAt'] = utc_now_iso()
                    command['dispatchedAt'] = command['updatedAt']
                    command['dispatchedAtEpoch'] = now
                    self._persist()
                    return {
                        key: value for key, value in command.items() if key != 'dispatchedAtEpoch'
                    }
            return None

    def complete_command(
        self,
        command_id: str,
        ok: bool,
        result: Any = None,
        error: str | None = None,
    ) -> dict[str, Any] | None:
        with self._lock:
            for command in self._state['commands']:
                if command.get('id') != command_id:
                    continue
                command['status'] = 'succeeded' if ok else 'failed'
                command['updatedAt'] = utc_now_iso()
                command['result'] = result
                command['error'] = error
                self._persist()
                self._condition.notify_all()
                return {
                    key: value for key, value in command.items() if key != 'dispatchedAtEpoch'
                }
            return None

    def wait_for_command_result(self, command_id: str, timeout_sec: float) -> dict[str, Any] | None:
        deadline = time.time() + timeout_sec
        with self._condition:
            while True:
                command = self.get_command(command_id)
                if command and command.get('status') in {'succeeded', 'failed'}:
                    return command
                remaining = deadline - time.time()
                if remaining <= 0:
                    return None
                self._condition.wait(timeout=min(0.5, remaining))

    def get_command(self, command_id: str) -> dict[str, Any] | None:
        with self._lock:
            for command in self._state['commands']:
                if command.get('id') == command_id:
                    return {
                        key: value for key, value in command.items() if key != 'dispatchedAtEpoch'
                    }
        return None

    def get_capture_job(self) -> Any:
        with self._lock:
            return self._state.get('captureJob')

    def list_tweets(self, query: dict[str, list[str]]) -> list[dict[str, Any]]:
        with self._lock:
            tweets = list(self._state['tweets'].values())

        tweet_id = (query.get('tweetId') or [None])[0]
        surface = (query.get('surface') or [None])[0]
        job_id = (query.get('jobId') or [None])[0]
        since = (query.get('since') or [None])[0]
        limit_raw = (query.get('limit') or ['100'])[0]

        try:
            limit = max(1, min(int(limit_raw), 500))
        except ValueError:
            limit = 100

        def include(tweet: dict[str, Any]) -> bool:
            if tweet_id and str(tweet.get('tweetId') or '') != tweet_id:
                return False
            if surface and str(tweet.get('surface') or '') != surface:
                return False
            if job_id and str(tweet.get('jobId') or tweet.get('context', {}).get('jobId') or '') != job_id:
                return False
            if since:
                captured_at = str(tweet.get('capturedAt') or '')
                if captured_at and captured_at < since:
                    return False
            return True

        filtered = [tweet for tweet in tweets if include(tweet)]
        filtered.sort(
            key=lambda item: (
                str(item.get('capturedAt') or ''),
                str(item.get('tweetId') or ''),
            ),
            reverse=True,
        )
        return filtered[:limit]

    def summary(self) -> dict[str, Any]:
        with self._lock:
            pending_commands = [
                command
                for command in self._state['commands']
                if command.get('status') in {'pending', 'dispatched'}
            ]
            return {
                'ok': True,
                'relay': {
                    'basePath': self.base_path,
                    'lastSyncAt': self._state.get('lastSyncAt'),
                    'pendingCommandCount': len(pending_commands),
                },
                'captureJob': self._state.get('captureJob'),
                'exportedTweetCount': len(self._state['tweets']),
                'bridge': self._state.get('bridge'),
                'stats': self._state.get('stats'),
            }


class RelayHandler(BaseHTTPRequestHandler):
    server_version = 'TSFRelay/0.1'

    def _json(self, status: int, payload: Any) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _text(
        self,
        status: int,
        payload: str,
        content_type: str = 'text/plain; charset=utf-8',
    ) -> None:
        encoded = payload.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _parse_body(self) -> Any:
        length = int(self.headers.get('Content-Length') or '0')
        if length <= 0:
            return None
        raw = self.rfile.read(length)
        if not raw:
            return None
        try:
            return json.loads(raw.decode('utf-8'))
        except Exception:
            return None

    def _require_auth(self, relative_path: str) -> bool:
        token = getattr(self.server, 'relay_token', '')
        if not token or relative_path == '/health':
            return True
        auth = self.headers.get('Authorization') or ''
        return auth == f'Bearer {token}'

    def _route(self) -> tuple[str, dict[str, list[str]]]:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip('/') or '/'
        base_path = getattr(self.server, 'base_path', '/bridge')
        if path == base_path:
            relative = '/'
        elif path.startswith(f'{base_path}/'):
            relative = path[len(base_path):]
        else:
            relative = ''
        return relative or '', parse_qs(parsed.query)

    def do_GET(self) -> None:
        relative_path, query = self._route()
        if not relative_path:
            self._json(404, {'ok': False, 'error': 'Not found'})
            return
        if not self._require_auth(relative_path):
            self._json(401, {'ok': False, 'error': 'Unauthorized'})
            return

        store: RelayStore = self.server.store

        if relative_path == '/health':
            self._json(200, {'ok': True, 'time': utc_now_iso()})
            return

        if relative_path == '/status':
            self._json(200, store.summary())
            return

        if relative_path == '/jobs/capture/status':
            self._json(200, {'ok': True, 'job': store.get_capture_job()})
            return

        if relative_path == '/tweets':
            items = store.list_tweets(query)
            self._json(200, {'ok': True, 'items': items, 'count': len(items)})
            return

        if relative_path == '/tweets.ndjson':
            items = store.list_tweets(query)
            payload = '\n'.join(json.dumps(item, ensure_ascii=False) for item in items)
            self._text(200, payload, 'application/x-ndjson; charset=utf-8')
            return

        if relative_path == '/extension/commands/next':
            self._json(200, {'ok': True, 'command': store.next_command()})
            return

        self._json(404, {'ok': False, 'error': 'Not found'})

    def do_POST(self) -> None:
        relative_path, _ = self._route()
        if not relative_path:
            self._json(404, {'ok': False, 'error': 'Not found'})
            return
        if not self._require_auth(relative_path):
            self._json(401, {'ok': False, 'error': 'Unauthorized'})
            return

        payload = self._parse_body()
        store: RelayStore = self.server.store
        wait_timeout = getattr(self.server, 'wait_timeout_sec', 20.0)

        if relative_path == '/execute':
            command = payload.get('command') if isinstance(payload, dict) else None
            if not isinstance(command, dict):
                self._json(400, {'ok': False, 'error': 'Missing command payload'})
                return
            queued = store.queue_command('bridge', {'command': command})
            result = store.wait_for_command_result(queued['id'], wait_timeout)
            if result is None:
                self._json(504, {'ok': False, 'error': 'Timed out waiting for extension result'})
                return
            if result.get('status') == 'failed':
                self._json(500, {'ok': False, 'error': result.get('error') or 'Bridge command failed'})
                return
            self._json(200, {'ok': True, 'result': result.get('result')})
            return

        if relative_path == '/capture/sync':
            body = payload if isinstance(payload, dict) else {}
            source_type = body.get('sourceType')
            target_url = body.get('url')
            if not isinstance(source_type, str) or not source_type.strip():
                self._json(400, {'ok': False, 'error': 'Missing sourceType'})
                return
            if not isinstance(target_url, str) or not target_url.strip():
                self._json(400, {'ok': False, 'error': 'Missing url'})
                return

            source_type = source_type.strip()
            if source_type != 'x_tweet':
                self._json(400, {'ok': False, 'error': f'Unsupported sourceType: {source_type}'})
                return

            timeout_sec_raw = body.get('timeoutSec')
            try:
                timeout_sec = max(5, min(int(timeout_sec_raw), 120))
            except (TypeError, ValueError):
                timeout_sec = 20

            command = store.queue_command(
                'sync_capture',
                {
                    'sourceType': source_type,
                    'url': target_url.strip(),
                    'timeoutSec': timeout_sec,
                    'options': body.get('options') if isinstance(body.get('options'), dict) else {},
                },
            )

            result = store.wait_for_command_result(
                command['id'],
                max(wait_timeout, timeout_sec + SYNC_CAPTURE_COMMAND_GRACE_SEC),
            )
            if result is None:
                command_state = store.get_command(command['id']) or {}
                command_status = command_state.get('status') or 'pending'
                relay_summary = store.summary()
                last_sync_at = relay_summary.get('relay', {}).get('lastSyncAt')
                pending_count = relay_summary.get('relay', {}).get('pendingCommandCount')
                if not last_sync_at:
                    timeout_error = 'Extension has not synced with relay yet'
                elif command_status == 'pending':
                    timeout_error = 'Extension did not claim sync capture command before timeout'
                elif command_status == 'dispatched':
                    timeout_error = 'Extension claimed sync capture command but did not finish before timeout'
                else:
                    timeout_error = 'Timed out waiting for sync capture result'
                self._json(
                    504,
                    {
                        'ok': False,
                        'status': 'timeout',
                        'error': timeout_error,
                        'commandId': command['id'],
                        'commandStatus': command_status,
                        'lastSyncAt': last_sync_at,
                        'pendingCommandCount': pending_count,
                    },
                )
                return
            if result.get('status') == 'failed':
                self._json(
                    500,
                    {
                        'ok': False,
                        'status': 'failed',
                        'error': result.get('error') or 'Sync capture failed',
                    },
                )
                return

            capture_result = result.get('result')
            if not isinstance(capture_result, dict):
                self._json(500, {'ok': False, 'status': 'failed', 'error': 'Invalid sync capture result'})
                return

            payload_result = (
                capture_result.get('payload')
                if capture_result.get('kind') == 'sync_capture'
                else capture_result
            )
            if not isinstance(payload_result, dict):
                self._json(500, {'ok': False, 'status': 'failed', 'error': 'Invalid sync capture payload'})
                return

            status = payload_result.get('status')
            if status == 'timeout':
                self._json(504, payload_result)
                return
            if status in {'failed', 'login_required'}:
                self._json(422, payload_result)
                return

            self._json(200, payload_result)
            return

        if relative_path == '/jobs/capture/start':
            body = payload if isinstance(payload, dict) else {}
            command = store.queue_command(
                'capture',
                {
                    'action': 'start',
                    'params': {
                        'surface': body.get('surface') or 'home',
                        'maxTweets': body.get('maxTweets'),
                        'maxDurationSec': body.get('maxDurationSec'),
                    },
                },
            )
            self._json(202, {'ok': True, 'command': command})
            return

        if relative_path == '/jobs/capture/pause':
            command = store.queue_command('capture', {'action': 'pause'})
            self._json(202, {'ok': True, 'command': command})
            return

        if relative_path == '/jobs/capture/resume':
            command = store.queue_command('capture', {'action': 'resume'})
            self._json(202, {'ok': True, 'command': command})
            return

        if relative_path == '/jobs/capture/stop':
            body = payload if isinstance(payload, dict) else {}
            command = store.queue_command(
                'capture',
                {
                    'action': 'stop',
                    'reason': body.get('reason') or 'http_relay_stop',
                },
            )
            self._json(202, {'ok': True, 'command': command})
            return

        if relative_path == '/extension/sync':
            if not isinstance(payload, dict):
                self._json(400, {'ok': False, 'error': 'Missing sync payload'})
                return
            self._json(200, store.update_sync(payload))
            return

        if relative_path.startswith('/extension/commands/') and relative_path.endswith('/result'):
            parts = relative_path.split('/')
            if len(parts) != 5:
                self._json(404, {'ok': False, 'error': 'Not found'})
                return
            command_id = parts[3]
            if not isinstance(payload, dict):
                self._json(400, {'ok': False, 'error': 'Missing command result payload'})
                return
            record = store.complete_command(
                command_id,
                bool(payload.get('ok')),
                payload.get('result'),
                payload.get('error') if isinstance(payload.get('error'), str) else None,
            )
            if not record:
                self._json(404, {'ok': False, 'error': 'Command not found'})
                return
            self._json(200, {'ok': True, 'command': record})
            return

        self._json(404, {'ok': False, 'error': 'Not found'})

    def log_message(self, format: str, *args: Any) -> None:
        return


def build_server(args: argparse.Namespace) -> ThreadingHTTPServer:
    base_path = normalize_base_path(args.base_path)
    store = RelayStore(Path(args.state_file), base_path)
    server = ThreadingHTTPServer((args.host, args.port), RelayHandler)
    server.store = store  # type: ignore[attr-defined]
    server.base_path = base_path  # type: ignore[attr-defined]
    server.relay_token = args.token or ''  # type: ignore[attr-defined]
    server.wait_timeout_sec = float(args.wait_timeout_sec)  # type: ignore[attr-defined]
    return server


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Twitter Stream Forwarder local HTTP relay')
    parser.add_argument('--host', default='127.0.0.1', help='Bind host, defaults to 127.0.0.1')
    parser.add_argument('--port', type=int, default=3939, help='Bind port, defaults to 3939')
    parser.add_argument('--base-path', default='/bridge', help='HTTP base path, defaults to /bridge')
    parser.add_argument(
        '--state-file',
        default='relay/data/relay-state.json',
        help='Persistent JSON state file',
    )
    parser.add_argument('--token', default='', help='Optional bearer token for non-health endpoints')
    parser.add_argument(
        '--wait-timeout-sec',
        type=float,
        default=20.0,
        help='Wait timeout for synchronous /execute bridge calls',
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    server = build_server(args)
    print(
        json.dumps(
            {
                'ok': True,
                'host': args.host,
                'port': args.port,
                'basePath': normalize_base_path(args.base_path),
                'stateFile': args.state_file,
            },
            ensure_ascii=False,
        )
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
