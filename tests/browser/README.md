# Edge 与 Chrome 浏览器回归

测试使用 Playwright 和临时浏览器配置。默认运行 Edge。测试 Chrome 时，将 `BROWSER_EXECUTABLE` 设为 Chrome for Testing 的可执行文件路径。两者都支持通过 `chrome://newtab/` 加载扩展的新标签页。

`npm run test:browser:pages` 检查右键菜单、搜索结果、直接输入内置地址，以及从另一浏览器导入的书签能否打开对应的管理页。

可选环境变量：

- `PLAYWRIGHT_MODULE`：Playwright 的模块路径；默认加载已安装的 `playwright`。
- `BROWSER_EXECUTABLE`：Edge 或 Chrome for Testing 的可执行文件路径，默认使用 Playwright 的 `msedge` 通道。
- `BROWSER_ARTIFACTS`：截图保存目录；默认创建临时目录。

`npm run test:browser:settings` 测试真实键盘、点击、下拉菜单与滑块操作，覆盖保存/取消、立即保存、失败后重试、间距实际像素、末行居中、重载持久化、输入校验、跨标签页修改、后台消息不可用，以及窄窗口下操作按钮可达性。常规单元和 DOM 回归仍使用 `npm test`。

## 快捷方式回归

`npm run test:browser:shortcuts` 构建当前扩展并运行浏览器测试，使用上述环境变量与隔离配置。

覆盖 9/11/16/19 个图标的整页前后翻页、横向滚动、首尾边界、不完整末页居中、0/80px 间距、390px 窄窗口、缩放后的页码收敛、删除至一页后的滚动复位，以及网址纠错后保存、跨标签页编辑/删除冲突、首次编辑默认图标后撤销。对每页断言可见图标集合、完整边界与每行居中，并保存末页和窄窗口截图。

## 拖拽、文件夹与图标

- `npm run test:browser:folders`：真实鼠标拖拽排序、合并文件夹、文件夹内排序、移出并解散文件夹、跨标签页移动/删除文件夹、重命名与撤销保护。
- `npm run test:browser:icons`：120 款内置线条图标、分类浏览、中英文筛选、透明文字预览、PNG 像素透明度、离线选择和重载持久化。所有外部网络默认拦截，直接验证随扩展发布的 SVG 资源。

这两项使用同样的独立浏览器配置和环境变量，不修改个人浏览器数据。


## 导入和本地搜索

- `npm run test:browser:migration` 在首页右键打开「设置 → 数据管理 → 从 iTab 导入」，检查取消、分组合并、内网书签、重复导入和整组打开。
- `npm run test:browser:search` 检查快捷方式分页的实际图标请求数、书签首次加载与拖动、隐藏面板的变更，以及拼音搜索和快速回车。
