import SwiftUI

struct ApiKeySettingsView: View {
    @AppStorage(AppConfig.apiKeyStorageKey) private var apiKey = "";
    @Environment(\.dismiss) private var dismiss;
    @State private var draftKey = "";

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(
                    colors: [
                        Color(red: 0.06, green: 0.09, blue: 0.18),
                        Color(red: 0.11, green: 0.08, blue: 0.2),
                        Color(red: 0.07, green: 0.02, blue: 0.17)
                    ],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 22) {
                        Text("Bing 图片 API 设置")
                            .font(.title)
                            .bold()
                            .foregroundStyle(.white)

                        Text("你需要在 Azure 中创建 Bing Search v7 的密钥，并粘贴到下方。应用不会保存任何其他个人信息。")
                            .font(.subheadline)
                            .foregroundStyle(.white.opacity(0.85))
                            .fixedSize(horizontal: false, vertical: true);

                        VStack(alignment: .leading, spacing: 12) {
                            Text("Subscription Key")
                                .font(.headline)
                                .foregroundStyle(.white.opacity(0.9));

                            SecureField("请输入 Bing API Key", text: $draftKey)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .padding(14)
                                .background(.ultraThinMaterial)
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                                .foregroundStyle(.white);

                            Text("可选：把 market 改为 zh-CN 或 en-US 等区域代码。")
                                .font(.footnote)
                                .foregroundStyle(.white.opacity(0.75));
                        }

                        HStack {
                            Button("清空") {
                                draftKey = "";
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(.white.opacity(0.2));

                            Button("保存") {
                                apiKey = draftKey.trimmingCharacters(in: .whitespacesAndNewlines);
                                dismiss();
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(.cyan);

                            Spacer(minLength: 0);
                        }

                        Divider()
                            .overlay(.white.opacity(0.2));

                        Link(
                            "前往 Azure 获取密钥",
                            destination: URL(string: "https://portal.azure.com/")!
                        )
                        .font(.subheadline)
                        .foregroundStyle(.blue.opacity(0.85));
                    }
                    .padding(22)
                }
            }
            .navigationTitle("设置")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") {
                        dismiss();
                    }
                }
            }
            .onAppear {
                draftKey = apiKey;
            }
        }
    }
}

