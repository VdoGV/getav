# GetAV 订阅源

本仓库提供 [GetAV](https://getav.co)（getav.co / getav.net）的订阅源，分为 **映匣源** 和 **DreamBy 源** 两个版本，按需选用。

## 一、映匣源（Yingxia / TVBox）

适用于映匣 Yingxia、TVBox 系播放器（TVBox / 影视仓 / 小苹果等）。

### 订阅方式

**方式 A — 聚合订阅（推荐）**

映匣 → 设置 → 添加订阅 → 从网络添加，填入：

```
https://raw.githubusercontent.com/VdoGV/getav-yingxia/main/tvbox.json
```

该配置内的 `api` 已指向本仓库的映匣 JS 源，导入后自动拉取。

**方式 B — 单源 JS**

若播放器支持直接添加 js 源，填入：

```
https://raw.githubusercontent.com/VdoGV/getav-yingxia/main/getav-yingxia.js
```

## 二、DreamBy 源

适用于 DreamBy 的自定义媒体库。

DreamBy → 自定义媒体库 → 导入，填入：

```
https://raw.githubusercontent.com/VdoGV/getav-yingxia/main/getav-library.js
```

站点无需填写。该版本已带完整注释，并内置播放修正（HLS 分片伪装改写 + 缓存）。

## 文件说明

| 文件 | 用途 |
|---|---|
| `getav-yingxia.js` | 映匣 TVBox JS 猫源，实现 init/home/homeVod/category/detail/search/play |
| `getav-library.js` | DreamBy 自定义媒体库，实现 getManifest/getHome/getHomeSection/getCategory/getDetail/getResourceVersions/resolvePlayback/search |
| `tvbox.json` | 映匣聚合订阅配置，`api` 指向映匣 JS 源 raw 链接 |

## 数据源

- 接口：getav.co 公开 JSON API
- 播放：HLS（`index.txt` 实为标准 m3u8，源内统一改写分片伪装以适配各播放器）
- 兼容：映匣源仅用 `req()` / 标准 JS，适配 QuickJS；DreamBy 源使用 DreamBy 自定义媒体库接口

## 更新

各源文件更新后，订阅链接不变，播放器重新拉取即可生效。
