import SwiftUI

struct ImageDetailView: View {
    let image: BingImage;
    @Environment(\.dismiss) private var dismiss;

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea();

                VStack(spacing: 0) {
                    AsyncImage(url: URL(string: image.contentUrl)) { phase in
                        switch phase {
                        case .empty:
                            ProgressView()
                                .tint(.white)
                                .frame(maxHeight: 340);
                        case .success(let loaded):
                            loaded
                                .resizable()
                                .scaledToFit()
                                .frame(maxHeight: 360);
                        case .failure:
                            ZStack {
                                RoundedRectangle(cornerRadius: 16)
                                    .fill(.white.opacity(0.12))
                                    .frame(height: 260)
                                Image(systemName: "photo")
                                    .font(.system(size: 40))
                                    .foregroundStyle(.white.opacity(0.6));
                            }
                        @unknown default:
                            EmptyView();
                        }
                    }
                    .padding(18);

                    VStack(alignment: .leading, spacing: 10) {
                        Text(image.name)
                            .font(.title2.bold())
                            .foregroundStyle(.white);

                        if let source = image.hostPageDisplayUrl {
                            Link("查看来源", destination: URL(string: source) ?? URL(string: "https://www.bing.com")!)
                                .foregroundStyle(.blue);
                        }

                        HStack {
                            if let width = image.width, let height = image.height {
                                Text("尺寸：\(width) × \(height)");
                            }
                            if let format = image.encodingFormat {
                                Text("格式：\(format.uppercased())");
                            }
                        }
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.8));

                        Spacer(minLength: 0);
                    }
                    .padding()
                    .frame(maxWidth: .infinity, alignment: .leading);
                }
            }
            .navigationTitle("图片详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("完成") {
                        dismiss();
                    }
                }
            }
        }
    }
}

