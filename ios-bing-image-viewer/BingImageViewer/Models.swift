import Foundation

struct BingImageSearchResponse: Decodable {
    let totalEstimatedMatches: Int?
    let value: [BingImage];
}

struct BingImage: Identifiable, Decodable, Hashable {
    let imageId: String?
    let name: String
    let thumbnailUrl: String?
    let contentUrl: String
    let hostPageDisplayUrl: String?
    let width: Int?
    let height: Int?
    let encodingFormat: String?

    var id: String {
        imageId ?? contentUrl
    }

    enum CodingKeys: String, CodingKey {
        case imageId
        case name
        case thumbnailUrl
        case contentUrl
        case hostPageDisplayUrl
        case width
        case height
        case encodingFormat
    }
}

enum BingImageError: LocalizedError {
    case noAPIKey
    case invalidResponse
    case requestFailed(statusCode: Int, message: String?)

    var errorDescription: String? {
        switch self {
        case .noAPIKey:
            return "请先在设置中填写 Bing Subscription Key。";
        case .invalidResponse:
            return "响应内容无效，无法解析。";
        case .requestFailed(let statusCode, let message):
            return "请求失败（HTTP \(statusCode)）: \(message ?? "unknown")";
        }
    }
}

