import Foundation
import SwiftUI

@MainActor
final class GalleryViewModel: ObservableObject {
    @Published var query = AppConfig.defaultSearchQuery;
    @Published var images: [BingImage] = [];
    @Published var isLoading = false;
    @Published var errorMessage = "";
    @Published var hasMorePages = true;
    @Published var totalEstimatedMatches: Int = 0;

    private let service = BingImageService();
    private var offset = 0;
    private var isLoadingPage = false;

    var hasAPIKey: Bool {
        !currentAPIKey().isEmpty;
    }

    func loadInitial() async {
        if images.isEmpty {
            await search(reset: true);
        }
    }

    func search(reset: Bool = false) async {
        let queryTrimmed = query.trimmingCharacters(in: .whitespacesAndNewlines);
        guard !queryTrimmed.isEmpty else {
            errorMessage = "请输入搜索关键词";
            return;
        }
        guard hasAPIKey else {
            errorMessage = BingImageError.noAPIKey.localizedDescription;
            return;
        }
        guard !isLoadingPage else {
            return;
        }

        if reset {
            offset = 0;
            hasMorePages = true;
            images.removeAll();
        }

        isLoadingPage = true;
        isLoading = true;
        errorMessage = "";

        do {
            let response = try await service.fetchImages(
                query: queryTrimmed,
                offset: offset,
                apiKey: currentAPIKey()
            );
            if reset {
                images = response.value;
            } else {
                let existing = Set(images.map(\.id));
                let filtered = response.value.filter { !existing.contains($0.id) };
                images.append(contentsOf: filtered);
            }
            if let total = response.totalEstimatedMatches {
                totalEstimatedMatches = total;
            }
            if response.value.count < AppConfig.pageSize {
                hasMorePages = false;
            }
            offset += response.value.count;
        } catch {
            errorMessage = error.localizedDescription;
            hasMorePages = false;
        }

        isLoading = false;
        isLoadingPage = false;
    }

    func loadMoreIfNeeded(current item: BingImage?) {
        guard let item = item else {
            return;
        }
        guard hasMorePages, !isLoadingPage else {
            return;
        }
        if item.id == images.last?.id {
            Task {
                await search();
            }
        }
    }

    func keyStatusMessage() -> String {
        hasAPIKey ? "已配置 Bing API Key" : "未配置 Bing API Key";
    }

    private func currentAPIKey() -> String {
        UserDefaults.standard.string(forKey: AppConfig.apiKeyStorageKey) ?? "";
    }
}

