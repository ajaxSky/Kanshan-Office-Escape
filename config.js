/**
 * 看山职场大逃杀 — 知乎 API 配置
 *
 * 在这里填写密钥，不要写进 URL、不要提交到公开仓库。
 * 留空即可完全离线游玩（所有 AI 功能自动走本地降级）。
 */
window.KANSHAN_CONFIG = {
  // Bearer 鉴权密钥，格式如 'Bearer xxxxxxxx'
  ZHIHU_TOKEN: 'Bearer f9ca31e9b397af5031b34c771dbaf3857ede3268',

  // API 根地址。留空 '' 即直连 https://developer.zhihu.com；
  // 若遇 CORS，启动 node proxy.js 后填 'http://localhost:8787'
  API_BASE: '',
};
