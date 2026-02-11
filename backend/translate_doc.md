需求是根据前端接口的请求，对帖子内容（content.text 字段）进行翻译，翻译完成后将结果存储到数据库中（可能需要新增一个字段用来存储翻译结果）并返回给前端用来展示。
翻译前先查看数据库是否已经翻译过，翻译过则直接返回给前端，没翻译则调用下面的类OpenAI 接口进行翻译。

``` python 
import requests

url = "https://api.siliconflow.cn/v1/chat/completions"

payload = {
    "model": "tencent/Hunyuan-MT-7B",
    "messages": [
        {
            "role": "user",
            "content": "把下面的文本翻译成英文，不要额外解释：{content}"
        }
    ]
}
headers = {
    "Authorization": "Bearer <token>",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

// 根据openai 标准接口进行解析
print(response.json())
```