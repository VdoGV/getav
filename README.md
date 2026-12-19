# GetAV · 映匣订阅源

GetAV（getav.co / getav.net）的 TVBox JS 猫源，适配映匣 Yingxia / TVBox 系播放器。

## 订阅方式（二选一）

### 方式 A — 聚合订阅（推荐）

映匣 → 设置 → 添加订阅 → 从网络添加，填入：

```
https://raw.githubusercontent.com/VdoGV/getav-yingxia/main/tvbox.json
```

该配置内的 `api` 已指向本仓库的 js 源文件，导入后自动拉取。

### 方式 B — 单源 JS

若你的播放器支持直接添加 js 源，填入：

```
https://raw.githubusercontent.com/VdoGV/getav-yingxia/main/getav-yingxia.js
```

## 文件说明

| 文件 | 用途 |
|---|---|
| `getav-yingxia.js` | TVBox JS 猫源，实现 init/home/homeVod/category/detail/search/play |
| `tvbox.json` | 聚合订阅配置，api 指向上面的 js raw 链接 |

## 数据源

- 接口：getav.co 公开 JSON API
- 播放：HLS（`index.txt` 实为标准 m3u8，源内统一改写为 `index.m3u8`）
- 兼容：映匣 iPhone/tv 的 QuickJS 环境，仅用 `req()` / 标准 JS

## 更新

更新 `getav-yingxia.js` 后，订阅链接不变，播放器重新拉取即可生效。
