import SwiftUI

struct GalleryView: View {
    @StateObject private var viewModel = GalleryViewModel();
    @State private var selectedImage: BingImage?;
    @State private var isSettingPresented = false;

    private let gridColumns = [
        GridItem(.adaptive(minimum: 165), spacing: 14)
    ];

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(
                    colors: [
                        Color(red: 0.06, green: 0.08, blue: 0.18),
                        Color(red: 0.08, green: 0.13, blue: 0.2),
                        Color(red: 0.1, green: 0.08, blue: 0.19)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea()

                VStack(spacing: 16) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Bing Image")
                            .font(.system(size: 32, weight: .heavy, design: .rounded));
                        Text("一个优雅的 Bing 图片画廊")
                            .font(.subheadline)
                            .foregroundStyle(.white.opacity(0.85));
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 12);

                    searchBar
                    configBadge

                    if let lastError = errorView {
                        lastError
                    }

                    contentList
                }
                .padding(.bottom, 12);
            }
            .navigationTitle("")
            .navigationBarHidden(true)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        isSettingPresented = true;
                    } label: {
                        Image(systemName: "slider.horizontal.3")
                            .font(.system(size: 15, weight: .semibold))
                    }
                }
            }
            .sheet(isPresented: $isSettingPresented) {
                ApiKeySettingsView()
            }
            .sheet(item: $selectedImage) { image in
                ImageDetailView(image: image)
            }
            .task {
                await viewModel.loadInitial();
            }
            .refreshable {
                await viewModel.search(reset: true);
            }
        }
    }

    @ViewBuilder
    private var errorView: some View {
        if !viewModel.errorMessage.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text(viewModel.errorMessage)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.red)
                Divider()
                    .overlay(.white.opacity(0.15));
            }
            .padding(.horizontal, 20);
        }
    }

    private var configBadge: some View {
        HStack {
            Text(viewModel.keyStatusMessage())
                .font(.caption)
                .foregroundStyle(viewModel.hasAPIKey ? .green : .yellow)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(.ultraThinMaterial, in: Capsule())

            if !viewModel.hasAPIKey {
                Text("请先配置 API Key")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.8))
            }
            Spacer();
        }
        .padding(.horizontal, 20);
    }

    private var searchBar: some View {
        HStack(spacing: 12) {
            TextField("搜索 Bing 图片（例如：cityscape）", text: $viewModel.query)
                .submitLabel(.search)
                .onSubmit {
                    Task {
                        await viewModel.search(reset: true);
                    }
                }
                .padding(14)
                .background(.white.opacity(0.12))
                .cornerRadius(15)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .foregroundStyle(.white)

            Button {
                Task {
                    await viewModel.search(reset: true);
                }
            } label: {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 16, weight: .bold))
                    .frame(width: 44, height: 44)
                    .background(.blue.gradient)
                    .foregroundStyle(.white)
                    .clipShape(RoundedRectangle(cornerRadius: 14))
            }
        }
        .padding(.horizontal, 20);
    }

    private var contentList: some View {
        ScrollView(showsIndicators: false) {
            if viewModel.images.isEmpty && viewModel.isLoading {
                VStack(spacing: 12) {
                    ProgressView("正在加载...")
                        .foregroundStyle(.white);
                }
                .padding(.top, 64);
            } else if viewModel.images.isEmpty {
                VStack(spacing: 10) {
                    Text("还没有结果")
                        .font(.headline)
                        .foregroundStyle(.white.opacity(0.9));
                    Text("输入关键词并开始搜索")
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.7));
                }
                .padding(.top, 80);
            } else {
                LazyVGrid(columns: gridColumns, spacing: 14) {
                    ForEach(viewModel.images) { item in
                        ImageGridItemView(image: item) {
                            selectedImage = item;
                        }
                        .onAppear {
                            viewModel.loadMoreIfNeeded(current: item);
                        }
                    }
                }
                .padding(.horizontal, 16);

                if viewModel.isLoading {
                    ProgressView()
                        .tint(.white)
                        .padding(16);
                } else if !viewModel.hasMorePages {
                    Text("已加载全部")
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.6))
                        .padding(.bottom, 20);
                }
            }
        }
    }
}

struct ImageGridItemView: View {
    let image: BingImage;
    let onTap: () -> Void;

    var body: some View {
        Button {
            onTap();
        } label: {
            VStack(spacing: 0) {
                AsyncImage(url: URL(string: image.thumbnailUrl ?? image.contentUrl)) { phase in
                    switch phase {
                    case .empty:
                        ZStack {
                            Rectangle()
                                .fill(.white.opacity(0.1))
                                .frame(height: 170)
                                .overlay {
                                    ProgressView()
                                        .tint(.white)
                                }
                        }
                    case .success(let loaded):
                        loaded
                            .resizable()
                            .scaledToFill()
                            .frame(height: 170)
                            .clipped()
                    case .failure:
                        ZStack {
                            Rectangle()
                                .fill(.white.opacity(0.1))
                                .frame(height: 170)
                                .overlay {
                                    Image(systemName: "photo")
                                        .foregroundStyle(.white.opacity(0.5));
                                }
                        }
                    @unknown default:
                        EmptyView();
                    }
                }
                .frame(maxWidth: .infinity)
                .overlay(alignment: .bottomLeading) {
                    LinearGradient(
                        colors: [.clear, .black.opacity(0.75)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 84)
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text(image.name)
                        .font(.caption)
                        .lineLimit(2)
                        .foregroundStyle(.white);

                    HStack {
                        Text([image.width, image.height]
                            .compactMap(\.self)
                            .map(String.init)
                            .joined(separator: "x")
                            .appending(" px"))
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.7));

                        Spacer();
                        if let format = image.encodingFormat {
                            Text(format.uppercased())
                                .font(.caption2)
                                .padding(4)
                                .background(.ultraThinMaterial, in: Capsule())
                                .foregroundStyle(.white.opacity(0.9));
                        }
                    }
                }
                .padding(10);
            }
            .background(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(.ultraThinMaterial)
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .stroke(.white.opacity(0.15), lineWidth: 1)
                    )
            )
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .shadow(color: .black.opacity(0.35), radius: 12, x: 0, y: 5);
        }
        .buttonStyle(.plain);
    }
}
