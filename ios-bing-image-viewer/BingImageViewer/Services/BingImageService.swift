import Foundation

struct BingImageService {
    private let endpoint = URL(string: "https://api.bing.microsoft.com/v7.0/images/search")!;
    private let session = URLSession.shared;

    func fetchImages(
        query: String,
        offset: Int,
        apiKey: String,
        market: String = AppConfig.defaultMarket
    ) async throws -> BingImageSearchResponse {
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return BingImageSearchResponse(totalEstimatedMatches: 0, value: []);
        }

        var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!;
        components.queryItems = [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "count", value: String(AppConfig.pageSize)),
            URLQueryItem(name: "offset", value: String(offset)),
            URLQueryItem(name: "mkt", value: market),
            URLQueryItem(name: "safeSearch", value: "moderate"),
            URLQueryItem(name: "imageType", value: "Photo")
        ];

        guard let url = components.url else {
            throw BingImageError.invalidResponse;
        }

        var request = URLRequest(url: url);
        request.httpMethod = "GET";
        request.setValue(apiKey, forHTTPHeaderField: "Ocp-Apim-Subscription-Key");

        let (data, response) = try await session.data(for: request);
        guard let http = response as? HTTPURLResponse else {
            throw BingImageError.invalidResponse;
        }

        guard (200...299).contains(http.statusCode) else {
            let msg = String(data: data, encoding: .utf8)?.prefix(160);
            throw BingImageError.requestFailed(statusCode: http.statusCode, message: msg.map(String.init));
        }

        let decoder = JSONDecoder();
        decoder.keyDecodingStrategy = .useDefaultKeys;
        return try decoder.decode(BingImageSearchResponse.self, from: data);
    }
}

