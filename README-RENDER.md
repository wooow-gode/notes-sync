# notes-sync 部署说明（Render 免费 Web Service）

## 选源
- Render Dashboard → New → Web Service
- 推荐 Public Git Repository：把本包推到一个普通名字的 GitHub 仓库（仓库里只有 server.js / package.json / config.example.json / Dockerfile / 本说明，无任何凭据），Render 填仓库 URL。
- Existing Image 需要先有公开镜像仓库，免费档不划算，不选。

## 构建/启动（Node 环境，不用 Docker 也行）
- Runtime: Node
- Build Command: npm install
- Start Command: npm start
- Instance Type: Free；Region: Singapore（优先）
- 服务名用普通名字（如 notes-sync），不要带 relay/entry/node/proxy 字样。

## 端口
- 代码读 PORT 环境变量（Render 自动注入），本地默认 7860。不要手动设 PORT。

## 环境变量（只写名和用途，真实值部署时填，不进仓库/群）
- CONFIG_JSON：整份配置 JSON（结构见 config.example.json：uuid / ws_path / upstream{type,host,port,sni}），真实值由 wooow 填。
- 或 CONFIG_URL：远程 JSON 地址（60 秒热更新），二选一；CONFIG_JSON 优先。
- 两者都不设时会读 ./config.json（仓库里没有此文件，会启动失败——所以必须设上面任意一个）。

## 健康检查
- Health Check Path: /
- GET / 返回 200 即正常。

## 已知限制
- 闲置 15 分钟休眠，唤醒约 1 分钟；保活巡检（每 10 分钟 ping /）可压睡眠，750 实例小时/月够单服务全月。
- 免费带宽约 5GB/月，超了无卡停服到下月，只适合轻量用。
