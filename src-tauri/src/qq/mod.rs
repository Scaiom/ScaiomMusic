pub mod amll_index;
pub mod catalog;
pub mod client;
pub mod credential;
pub mod login;
pub mod lyric;
pub mod models;
pub mod qmc;
pub mod sign;
pub mod stream;
pub mod tripledes;

use crate::netease::NeteaseClient;
use crate::qq::client::QqMusicClient;
use crate::qq::stream::LocalStreamProxy;

/// 全局共享应用状态：持有 QQ 音乐协议客户端、网易云音乐协议客户端与本地流式解密 HTTP 代理。
#[derive(Clone, Debug)]
pub struct AppState {
    pub client: QqMusicClient,
    pub netease: NeteaseClient,
    pub stream_proxy: LocalStreamProxy,
}

impl AppState {
    /// 初始化全局状态（自动加载双平台本地持久化登录凭据并创建延迟启动的本地音频代理）。
    pub fn new() -> Result<Self, String> {
        let client = QqMusicClient::new()?;
        let netease = NeteaseClient::new()?;
        let stream_proxy = LocalStreamProxy::new();
        Ok(Self {
            client,
            netease,
            stream_proxy,
        })
    }

    /// 幂等确保本地 HTTP Range 解密代理已监听就绪并返回端口。
    pub async fn ensure_stream_proxy_started(&self) -> Result<u16, String> {
        self.stream_proxy.ensure_started().await
    }
}
