# 实时通话后端开发文档

## 1. 项目目标

开发并维护实时通话后端服务。  
后端负责接入 App WebSocket、管理实时练习会话、转发用户音频、连接豆包实时对话服务、处理二进制协议，并将实时字幕和 AI 语音返回给 App。

该后端只负责用户练习场景里的实时通话能力，不承载纠错、发音分析、练习报告、用户系统、课程系统、订单系统、内容管理、后台管理、数据报表等其他业务模块。

## 2. 服务边界

### 只负责

- 实时通话 WebSocket 接入
- 实时练习会话创建和销毁
- App 上行音频接收
- 音频格式校验
- 豆包实时对话连接
- 豆包二进制协议编码 / 解码
- ASR、LLM、TTS 实时事件归一化
- 用户字幕、AI 字幕、AI 语音事件下发
- 实时通话错误事件下发
- 通话断开后的资源释放

### 不负责

- 用户注册、登录、鉴权
- 用户资料管理
- 课程管理
- 语法纠错
- 表达纠错
- 发音分析
- 练习报告
- 练习记录持久化
- 支付和订单
- 运营后台
- 内容 CMS
- 数据报表
- 文件上传
- 长期存储
- 非实时 REST 业务接口

如果后续需要这些能力，应由独立业务后端提供。实时通话后端只接收启动会话所需的轻量参数，不直接调用或承载其他业务模块。

## 3. 后端技术栈

| 分类 | 技术 |
| --- | --- |
| 运行时 | Node.js |
| 开发语言 | TypeScript |
| 后端框架 | Express |
| WebSocket 服务 | ws |
| HTTP 服务 | Express + Node.js HTTP Server |
| 本地开发运行 | tsx |
| 实时 AI 服务 | 火山 / 豆包 Realtime Dialogue |
| 协议处理 | 自定义二进制协议编码 / 解码 |
| 数据压缩 | gzip |
| 配置管理 | .env.local / .env |

## 4. 技术栈可行性结论

当前后端技术栈可以支撑 React Native App 复刻 Web 端实时效果。后端接收的是 JSON WebSocket 事件和 base64 PCM 音频，不依赖浏览器能力，因此 App 端替换音频采集和播放后，后端主体链路可以保持不变。

Express 只作为 HTTP 框架使用，负责健康检查和创建 HTTP server。实时通话链路仍由 `ws` 处理 WebSocket upgrade 和消息收发。

需要保持稳定的后端约束：

- 上行音频只接收 `PCM16 / 16kHz / mono / base64`
- 下行音频继续返回 `PCM16 / 24kHz / mono / base64`
- `session.ready` 之前不要求 App 上传音频
- `audio.output` 必须按模型返回顺序下发
- `user.interrupt` 后应尽快停止后续 AI 音频下发
- App 断开连接后必须释放豆包 session 和 connection
- 不生成、不存储、不下发纠错和发音分析结果

## 5. 后端模块设计

```text
server/
  index.ts
  realtime/
    browser-session.ts
    doubao-client.ts
    doubao-protocol.ts
    event-normalizer.ts
    scenario-prompts.ts
    session-registry.ts
    types.ts
```

后端目录应只保留实时通话相关模块。除健康检查外，不新增与实时通话无关的 Express route。

## 6. 后端核心职责

- 提供 `/ws/practice` WebSocket 入口
- 创建和管理实时练习会话
- 接收 App 上行事件
- 校验音频格式
- 连接豆包实时对话服务
- 发送豆包 `StartConnection`
- 发送豆包 `StartSession`
- 转发用户 PCM 音频帧
- 处理用户打断
- 处理会话结束
- 解码豆包二进制返回帧
- 归一化 ASR、LLM、TTS 实时事件
- 向 App 返回用户字幕、AI 字幕、AI 语音和错误事件

## 7. WebSocket 入口

### 地址

```text
/ws/practice
```

### 连接流程

```text
App 发起 WebSocket 连接
  -> Express 创建的 HTTP server 接收 upgrade
  -> ws 校验 path
  -> 创建 BrowserPracticeSession
  -> 监听 message / close / error
```

### 会话对象

```ts
export type BrowserPracticeSession = {
  sessionId: string;
  scenarioId?: ScenarioId;
  difficulty?: Difficulty;
  accent?: Accent;
  browserSocket: WebSocket;
  doubaoClient?: DoubaoRealtimeClient;
  startedAt: number;
  isEnded: boolean;
  audioFrameCount: number;
};
```

## 8. 接收 App 事件

### `session.start`

后端处理内容：

- 保存场景、难度、口音
- 创建豆包实时客户端
- 构建场景 prompt
- 连接豆包实时 WebSocket
- 等待豆包 `SessionStarted`
- 返回 `session.ready`

### `audio.input`

后端处理内容：

- 校验 `format === "pcm16"`
- 校验 `sampleRate === 16000`
- base64 解码音频
- 编码成豆包 `TaskRequest`
- 发送给豆包实时服务

### `user.interrupt`

后端处理内容：

- 调用豆包客户端 interrupt
- 结束当前模型输出

### `session.end`

后端处理内容：

- 关闭豆包 session
- 关闭豆包 connection
- 从 session registry 移除会话

## 9. 发送给 App 的事件

```ts
export type ServerRealtimeEvent =
  | {
      type: "session.ready";
      sessionId: string;
    }
  | {
      type: "transcript.partial";
      turnId: string;
      speaker: "user" | "assistant";
      text: string;
    }
  | {
      type: "transcript.final";
      turnId: string;
      speaker: "user" | "assistant";
      text: string;
    }
  | {
      type: "audio.output";
      turnId: string;
      audioBase64: string;
      format: "pcm16";
      sampleRate: number;
    }
  | {
      type: "error";
      code: string;
      message: string;
      recoverable: boolean;
    };
```

## 10. 豆包实时客户端

### 连接配置

```env
VOLC_APP_ID=your_app_id
VOLC_ACCESS_KEY=your_access_key
VOLC_APP_KEY=your_app_key
VOLC_RESOURCE_ID=volc.speech.dialog
VOLC_REALTIME_BASE_URL=wss://openspeech.bytedance.com/api/v3/realtime/dialogue
VOLC_TTS_SPEAKER=your_speaker
```

### 连接请求头

```text
X-Api-App-ID
X-Api-Access-Key
X-Api-Resource-Id
X-Api-Connect-Id
X-Api-App-Key
```

### 豆包连接流程

```text
创建豆包 WebSocket
  -> WebSocket open
  -> 发送 StartConnection
  -> 发送 StartSession
  -> 等待 ConnectionStarted
  -> 等待 SessionStarted
  -> 标记后端会话 ready
```

## 11. 豆包协议事件

| 事件 | 含义 |
| --- | --- |
| StartConnection | 开始连接 |
| FinishConnection | 结束连接 |
| StartSession | 开始会话 |
| FinishSession | 结束会话 |
| TaskRequest | 发送音频任务 |
| ConnectionStarted | 连接已开始 |
| ConnectionFailed | 连接失败 |
| SessionStarted | 会话已开始 |
| SessionFailed | 会话失败 |
| AsrResponse | 用户语音识别结果 |
| ChatResponse | AI 文本回复 |
| ChatEnded | AI 文本回复结束 |
| TtsResponse | AI 语音片段 |
| TtsEnded | AI 语音结束 |
| SessionFinished | 会话完成 |

## 12. 模型事件归一化

### ASR 事件

豆包 `AsrResponse` 转成：

```ts
{
  type: "transcript_partial" | "transcript_final",
  speaker: "user",
  text,
  turnId
}
```

### Chat 事件

豆包 `ChatResponse` 转成：

```ts
{
  type: "transcript_partial",
  speaker: "assistant",
  text,
  turnId
}
```

豆包 `ChatEnded` 转成：

```ts
{
  type: "transcript_final",
  speaker: "assistant",
  text,
  turnId
}
```

### TTS 事件

豆包 `TtsResponse` 转成：

```ts
{
  type: "assistant_audio",
  audioBase64,
  format: "pcm16",
  sampleRate: 24000,
  turnId
}
```

## 13. 场景 Prompt

后端根据以下参数生成 system prompt：

- `scenarioId`
- `difficulty`
- `accent`

支持的场景：

| 场景 | 说明 |
| --- | --- |
| interview | 面试口语 |
| restaurant | 点餐口语 |
| meeting | 会议口语 |

支持的难度：

| 难度 | 说明 |
| --- | --- |
| beginner | 初级 |
| intermediate | 中级 |
| advanced | 高级 |

支持的口音：

| 口音 | 说明 |
| --- | --- |
| us | 美式英语 |
| uk | 英式英语 |

Prompt 只用于实时对话角色设定和用户练习场景控制，不要求模型返回纠错、发音分析、练习评分或结构化报告。

## 14. 错误事件

后端统一返回：

```ts
{
  type: "error",
  code: string,
  message: string,
  recoverable: boolean
}
```

常见错误：

| code | 说明 |
| --- | --- |
| INVALID_JSON | App 消息不是合法 JSON |
| INVALID_AUDIO_FORMAT | 音频格式不符合要求 |
| DOUBAO_CONNECT_FAILED | 豆包连接失败 |
| DOUBAO_AUTH_FAILED | 豆包鉴权失败 |
| DOUBAO_CLOSED | 豆包连接异常关闭 |
| SERVER_ERROR | 服务端异常 |

## 15. 后端环境配置

```env
REALTIME_SERVER_PORT=3001
VOLC_APP_ID=your_app_id
VOLC_ACCESS_KEY=your_access_key
VOLC_APP_KEY=your_app_key
VOLC_RESOURCE_ID=volc.speech.dialog
VOLC_REALTIME_BASE_URL=wss://openspeech.bytedance.com/api/v3/realtime/dialogue
VOLC_TTS_SPEAKER=your_speaker
DOUBAO_MOCK=false
DOUBAO_DEBUG=false
```

## 16. 后端验收标准

- `/health` 可以返回 `{ ok: true }`
- `/ws/practice` 可以正常建立 WebSocket 连接
- 收到 `session.start` 后可以成功连接豆包
- 豆包会话成功后可以返回 `session.ready`
- 可以接收 `audio.input`
- 可以校验音频格式
- 可以转发音频到豆包
- 可以解析豆包 ASR 事件
- 可以解析豆包 Chat 事件
- 可以解析豆包 TTS 事件
- 可以向 App 返回 `transcript.partial`
- 可以向 App 返回 `transcript.final`
- 可以向 App 返回 `audio.output`
- 不向 App 返回 `correction.item`
- 不向 App 返回 `pronunciation.issue`
- 可以处理 `user.interrupt`
- 可以处理 `session.end`
- App 断开时可以释放会话资源
- 连续会话 5 分钟内无明显内存泄漏
- 音频帧高频上行时 WebSocket 不出现阻塞性堆积
- `audio.output` 下发顺序与模型返回顺序一致
- 不包含纠错、发音分析、用户、课程、订单、后台管理等非实时通话功能模块