/**
 * 卖家后台 lotmi 域名上的「占位」内容脚本（v2.2.9.216）
 *
 * 为什么需要它：
 *   卖家后台新增域名 seller.lotmi-market.com / seller.lotmi.cn，
 *   拆单、打印面单、退货取消日期、company_id 读取等功能都要在这些页面上
 *   用 chrome.scripting.executeScript 注入函数。
 *
 *   而 executeScript 只认 Chrome 的 scriptable_hosts —— 它由
 *   content_scripts.matches 决定，host_permissions 单独写不够。
 *   旧版 manifest 里没有 lotmi 域名，注入直接报：
 *     "Cannot Access contents of url
 *      https://seller.lotmi-market.com/app/postings/crossborder/fbs
 *      Extension manifest must request permission to access this host."
 *
 *   把 lotmi 域名写进 content_scripts（配这个空脚本）后即可注入，
 *   不需要用户在 chrome://extensions 里手动放行「在所有网站上」。
 *
 * 本文件故意什么都不做，只是为了拿到可注入权限。
 */
(function () {
  try {
    // 仅留一个痕迹便于排查；不做任何 DOM 改动，避免干扰卖家后台页面。
    if (window.top === window) {
      window.__zhumengLotmiInjectable = true;
    }
  } catch (_e) { /* 忽略 */ }
})();
