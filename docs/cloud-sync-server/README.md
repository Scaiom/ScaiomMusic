# ScaiomMusic 听歌档案云端同步服务端（零依赖开箱即用 VPS 模板）

本目录提供 **ScaiomMusic 听歌档案云端同步** 的官方参考服务端实现：基于纯 **Node.js 20+/22** 内置模块构建，**零第三方依赖（无需 `npm install`）**，内存占用极低（约 25MB），3 步即可部署到任意 Linux VPS，让多台电脑上的听歌时长、播放次数、年度报告与官方档案基线安全无冲突漫游。

---

## 核心特性

- **零外部依赖**：仅依赖 `node:http`、`node:fs/promises`、`node:crypto`、`node:path`，无供应链风险。
- **高强度安全防线**：
  - 强制要求配置 `AUTH_TOKEN`，启动未设密钥直接拒绝启动；
  - 采用 `SHA-256` + `crypto.timingSafeEqual` 常数时间比对 Bearer Token，杜绝时序侧信道泄露；
  - 严格正则校验 `profile` 命名空间（`[a-zA-Z0-9_-]{1,64}`）并二次校验绝对路径前缀，彻底杜绝路径穿越；
  - 请求体大小双层限制（`Content-Length` 预检 + 流式字节累计截断），防止超大包体打爆内存；
  - `PUT` 写入先落临时文件并 `fsync`，再原子 `rename` 替换目标文件，断电或并发同步绝不写坏档案。
- **单机多档案隔离**：通过 `Profile ID` 支持一台 VPS 同时服务多位家庭成员或多个账号。
- **开放极简协议**：核心仅 2 个 REST 端点（`GET` / `PUT /api/v1/archive`），任何开发者也可用 Cloudflare Workers / Go / Python / PHP 轻松自研兼容后端。

---

## 一、VPS 3 步快速部署（Docker Compose 推荐）

前提：VPS 已安装 Docker 与 Docker Compose v2。

### 第 1 步：上传本目录到 VPS

将 `docs/cloud-sync-server/` 整个目录复制到 VPS（例如 `/opt/scaiom-cloud-sync`）：

```bash
mkdir -p /opt/scaiom-cloud-sync
cd /opt/scaiom-cloud-sync
# 将 server.mjs、Dockerfile、docker-compose.yml 放入此目录
```

### 第 2 步：生成高强度随机密钥并创建 `.env`

```bash
cat > .env <<EOF
AUTH_TOKEN=$(openssl rand -hex 32)
PORT=8787
MAX_BODY_MB=10
EOF

# 查看生成的 AUTH_TOKEN，稍后填进 ScaiomMusic 设置页
cat .env
```

> 建议立即用 `chmod 600 .env` 保护密钥文件权限。

### 第 3 步：启动容器并验证健康状态

```bash
docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:8787/health
```

看到 `{"ok":true,"service":"scaiom-cloud-sync","uptimeSec":...}` 即表示服务端运行成功！

---

## 二、免 Docker 原生 Node.js + systemd 部署（适合极简 VPS）

如果 VPS 已安装 Node.js 20+（`node -v`），无需 Docker 也可直接运行：

```bash
sudo mkdir -p /opt/scaiom-cloud-sync /var/lib/scaiom-cloud-sync
sudo cp server.mjs /opt/scaiom-cloud-sync/server.mjs
sudo useradd --system --no-create-home --shell /usr/sbin/nologin scaiom || true
sudo chown -R scaiom:scaiom /var/lib/scaiom-cloud-sync
```

创建 `/etc/systemd/system/scaiom-cloud-sync.service`：

```ini
[Unit]
Description=ScaiomMusic Listening Archive Cloud Sync Server
After=network.target

[Service]
Type=simple
User=scaiom
Group=scaiom
WorkingDirectory=/opt/scaiom-cloud-sync
Environment="HOST=127.0.0.1"
Environment="PORT=8787"
Environment="DATA_DIR=/var/lib/scaiom-cloud-sync"
Environment="MAX_BODY_MB=10"
Environment="AUTH_TOKEN=请替换为openssl_rand_-hex_32生成的强随机密钥"
ExecStart=/usr/bin/node /opt/scaiom-cloud-sync/server.mjs
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/scaiom-cloud-sync

[Install]
WantedBy=multi-user.target
```

启用并启动服务：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now scaiom-cloud-sync
sudo systemctl status scaiom-cloud-sync
```

---

## 三、HTTPS 反向代理配置（强烈建议启用 TLS）

生产环境请务必通过 HTTPS 暴露服务，避免 Bearer Token 与听歌记录在公网明文传输。以下任选 Caddy 或 Nginx 之一。

### 方案 A：Caddy 2 自动申请并续签 HTTPS（最省心）

假设域名 `sync.your-domain.com` 已解析至本 VPS，编辑 `/etc/caddy/Caddyfile`：

```caddy
sync.your-domain.com {
    encode zstd gzip
    request_body {
        max_size 12MB
    }
    reverse_proxy 127.0.0.1:8787
}
```

重载生效：

```bash
sudo systemctl reload caddy
```

### 方案 B：Nginx + Let's Encrypt (Certbot)

创建 `/etc/nginx/sites-available/scaiom-cloud-sync.conf`：

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name sync.your-domain.com;

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name sync.your-domain.com;

    ssl_certificate     /etc/letsencrypt/live/sync.your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/sync.your-domain.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;

    # 需略大于服务端 MAX_BODY_MB（默认 10MB）
    client_max_body_size 12m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
}
```

启用配置并重载：

```bash
sudo ln -s /etc/nginx/sites-available/scaiom-cloud-sync.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

---

## 四、在 ScaiomMusic 客户端填写配置

打开 ScaiomMusic → 左侧栏 **偏好设置** → 找到 **「听歌档案云端同步（开放自建接口）」** 卡片：

1. 打开右上角总开关 **启用**；
2. 模式选择 **「自定义 REST API（VPS 推荐）」**；
3. 填入以下参数：
   - **接口地址 URL**：`https://sync.your-domain.com/api/v1/archive`
   - **访问密钥 Bearer Token**：粘贴 `.env` 中的 `AUTH_TOKEN`
   - **档案命名空间 Profile ID**：保持 `default`（或自定义如 `scaiom-home`）
   - **本机设备标识名**：填写便于辨认的名字，如 `家里台式机` / `公司笔记本`
4. 点击 **「测试连接」**，看到 `HTTP 404 · 首次同步将自动初始化` 或 `HTTP 200 · 云端已有存档` 即连通成功；
5. 点击 **「保存配置」**，再点击 **「立即双向同步」** 即可完成首次云端建档！

> **不想自建 VPS？** 你也可以直接在客户端切换为 **「通用 WebDAV」** 模式，填入坚果云、Nextcloud 或 OpenList/AList 的 WebDAV 地址、账号与应用密码即可同步，同样支持多设备按设备分桶无冲突合并。

---

## 五、开放 REST 协议规范（供第三方后端自由对接）

ScaiomMusic 桌面端通过纯 Rust `reqwest` 客户端发起请求（无浏览器 CORS 限制）。任何实现了以下 2 个核心端点的服务（如 Cloudflare Workers + KV/R2、Deno Deploy、Go、Rust、Python FastAPI 等）均可无缝接入 ScaiomMusic。

### 通用约定

| 项目 | 规范 |
| --- | --- |
| 鉴权请求头 | `Authorization: Bearer <token>`（若用户配置了访问密钥则携带） |
| 档案命名空间 | 查询参数 `?profile=<id>` 与请求头 `X-Scaiom-Profile: <id>` 同时发送；合法字符集 `[a-zA-Z0-9_-]{1,64}`，缺省为 `default` |
| 编码格式 | 统一 `UTF-8` JSON（`Content-Type: application/json; charset=utf-8`） |

### 端点列表

#### 1. `GET /health`（可选，免鉴权）

用于容器健康检查与监控探活。

- **响应 `200 OK`**：
  ```json
  { "ok": true, "service": "scaiom-cloud-sync", "uptimeSec": 120 }
  ```

#### 2. `GET /api/v1/archive`

客户端在 **测试连接** 与 **双向同步第 1 步（Pull）** 时调用。

- **请求头**：
  - `Authorization: Bearer <token>`
  - `X-Scaiom-Profile: default`
- **成功响应 `200 OK`**：
  - 响应头附带 `Content-Type: application/json; charset=utf-8` 与可选 `ETag: "<hash>"`
  - 响应体为上次保存的完整听歌档案 JSON 原文
- **首次无档案响应 `404 Not Found`**：
  ```json
  { "error": "not_found", "profile": "default" }
  ```
  > 客户端会将 `404` 视为「连通正常但云端尚未初始化」，测试连接显示通过，并在首次双向同步时自动 `PUT` 创建档案。
- **鉴权失败 `401 Unauthorized`**：
  ```json
  { "error": "unauthorized", "message": "缺少或无效的 Bearer Token" }
  ```

#### 3. `PUT /api/v1/archive`

客户端在本地完成多设备 CRDT 无冲突合并后，于 **双向同步第 4 步（Push）** 调用。

- **请求头**：
  - `Authorization: Bearer <token>`
  - `X-Scaiom-Profile: default`
  - `Content-Type: application/json; charset=utf-8`
- **请求体**：合法 JSON 对象（`version: 2` 听歌档案，包含按 `deviceId` 分桶的 `devices` 字典与 `officialSnapshot` 官方档案基线）。
- **成功响应 `200 OK`**：
  - 响应头附带 `ETag: "<hash>"`
  - 响应体：
    ```json
    {
      "ok": true,
      "profile": "default",
      "bytes": 48291,
      "etag": "a1b2c3d4e5f6...",
      "updatedAt": 1767085957000
    }
    ```
- **错误状态码约定**：
  - `400 Bad Request`：非法 `profile` 或非合法 JSON 对象
  - `401 Unauthorized`：缺失或错误的 Bearer Token
  - `405 Method Not Allowed`：不支持的 HTTP 方法
  - `413 Payload Too Large`：请求体超过 `MAX_BODY_MB` 上限

---

## 六、环境变量参考与端到端自检

| 变量名 | 是否必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `AUTH_TOKEN` | **必填** | 无 | 访问密钥；未配置时进程直接退出 |
| `PORT` | 可选 | `8787` | HTTP 监听端口 |
| `HOST` | 可选 | `0.0.0.0` | 监听网卡地址 |
| `DATA_DIR` | 可选 | `/data` | 档案 JSON 持久化目录 |
| `MAX_BODY_MB` | 可选 | `10` | 单次 `PUT` 最大体积（MB，上限 100） |

### 使用 `curl` 验证接口

```bash
export BASE="https://sync.your-domain.com"
export TOKEN="你的AUTH_TOKEN"

# 1. 健康探针
curl -s "$BASE/health"

# 2. 鉴权拦截校验（应返回 401）
curl -i "$BASE/api/v1/archive?profile=default"

# 3. 首次拉取（未上传前应返回 404）
curl -i "$BASE/api/v1/archive?profile=default" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Scaiom-Profile: default"

# 4. 写入测试 JSON（应返回 200 及 etag）
curl -i -X PUT "$BASE/api/v1/archive?profile=default" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Scaiom-Profile: default" \
  -H "Content-Type: application/json; charset=utf-8" \
  -d '{"version":2,"updatedAt":1767085957000,"devices":{},"officialSnapshot":null}'

# 5. 回读验证（应返回 200 且内容完全一致）
curl -i "$BASE/api/v1/archive?profile=default" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Scaiom-Profile: default"
```

---

## 七、备份与迁移

Docker Volume `scaiom_sync_data` 中每个命名空间对应一个标准 JSON 文件（例如 `/data/default.json`）。可随时备份：

```bash
docker run --rm \
  -v scaiom_sync_data:/data:ro \
  -v "$(pwd)":/backup \
  alpine tar czf /backup/scaiom-sync-backup-$(date +%F).tar.gz -C /data .
```

此外，ScaiomMusic 桌面端设置页也随时提供 **「导出 JSON 备份」** 与 **「导入合并备份」**，即便更换 VPS 或完全离线也能无损迁移全部多设备听歌档案。
