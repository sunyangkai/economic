# 投研工作区 · 项目总入口

> 本项目分**两侧**：**页面展示**（React 行情页 + 命令行工具，代码在 `src/` `public/` `scripts/`）与**文档研究**（A 股个股 / 行业研究生产线，全部在 `doc/`）。
> 两侧共用同一套底座：`api/`（数据获取）与 `tools/`（纯计算）。
> 本文件只做**两侧导航**，各自细节一律下沉到被指向的入口文件。

## 一、页面展示

**入口**：`src/index.jsx`（React 挂载点）、`public/index.html`（HTML 模板）。

| 位置 | 内容 |
| --- | --- |
| `src/pages/KlinePage.jsx` | K 线行情页主界面（一行「代码查询 + 快捷/叠加/筛选 三个抽屉」；左 K 线 / 右 分时图分栏；分时图 1.5 秒自动刷新） |
| `src/pages/VolumeComparePage.jsx` | 大盘分时量能对比页（顶部「指标 + 刷新」工具栏 → 多指数同刻面板 → 单指数昨日 vs 今日逐分钟成交走势；指数切换靠点击面板行，不再有独立 tab） |
| `src/components/IndexVolumePanel.jsx` | 多指数分时量能面板（一行一个指数同刻横比：涨跌幅、同期量/额、同期差、强弱条、推算全天、占两市；点行切换主图） |
| `src/components/KlineChart.jsx` | ECharts 图表组件（配色取自 `chartColors()`：轴 / 网格 / tooltip / 滑块随主题变化）；日线时成交量副图末根叠加**虚拟成交量**虚线柱 |
| `src/components/IntradayChart.jsx` | 个股 / 指数的当日分时图（价格线 + 均价线 + 昨收/最高/最低三条虚线 + 每分钟量柱），供 K 线页右侧使用 |
| `src/components/Drawer.jsx` | 通用侧边抽屉（Esc / 遮罩关闭、锁背景滚动、打开后焦点入内），K 线页的「快捷」「筛选」都用它 |
| `src/components/VolumeTrendChart.jsx` | 量能对比图（上格两日累计曲线 + 下格每分钟量柱，配色随主题） |
| `src/utils/` | `format.js` 数据格式化、`indicator.js` 技术指标（MA / MACD / RSI）、`chartTheme.js` 图表主题取色（ECharts 不写死颜色，从 `:root` 的 `--chart-*` / `--c-*` 变量读） |
| `src/styles.css` | 页面**宣纸（浅色）**主题色板（`color-scheme: light`，变量集中在 `:root`；底部是宣纸组件细则） |
| `public/` | `index.html` 模板（内联 `#f4efe6` 纸色背景 + `theme-color`，避免首屏闪白）、`favicon.svg`（图标） |
| `api/kline.js` | K 线数据接口（腾讯行情：日 / 周 / 月线、分钟线、实时快照），浏览器可直连；日线端点主备双主机自动切换（`ifzq` ↔ `web.ifzq`，后者偶发 WAF 501） |
| `api/trends.js` | 大盘分时接口（**腾讯 web.ifzq day/query**：最近 5 个交易日的逐分钟价 / 量 / 额，含「沪深两市」多指数求和；`getIndexTrendsBatch` 批量取数带并发上限），浏览器可直连 |
| `tools/volumeCompare.js` | 分时量能对比纯计算（两日对齐、累计曲线、同期差、按昨日节奏外推全天；`summarizeMultiIndex` 汇总多指数面板行） |
| `tools/overlay.js` | K 线 / 分时「叠加品种」归一化纯计算（起点对齐 + 按涨跌幅映射，日 K 走 OHLC、分时走价格点；日期按字符串对齐以容忍停牌） |
| `scripts/stockScreener.js` | 命令行选股器（市值 + 营收同比筛选，导出 CSV），`node scripts/stockScreener.js --help` |
| `webpack.config.js` | 构建配置（devServer 端口 5180，输出 `dist/`） |

**命令**

```
npm run dev       # 开发服务器，http://127.0.0.1:5180
npm run build     # 生产构建到 dist/
npm run preview   # 生产模式预览，端口 5181
```

页面路由（hash）：

| 地址 | 页面 |
| --- | --- |
| `/` 或 `#/kline` | K 线行情 |
| `#/volume` | 大盘分时量能对比（取上次选择的指数） |
| `#/volume/<key>` | 直达指定指数（面板中点击任一行同样会切到这里）：`sh` `sz` `szzz` `sz50` `cyb` `hs300` `zz1000` `kc50` `kczz` `bj50` `all`（沪深两市合计） |

> 面板口径：顶部表格一次拉齐 11 个指数（`getIndexTrendsBatch`，4 路并发），同一时点横比；
> 「同期差」= 今日此刻累计 ÷ 昨日同一分钟累计 − 1，「推算全天」= 按昨日「同刻占全天比例」外推，
> 「占两市」分母为沪深两市合计，各指数成分互相重叠、占比之和不为 100%。
>
> 腾讯源两条口径：①接口每行是**当日累计量 / 额**，`api/trends.js` 已做相邻差分还原成每分钟口径；
> ②完整交易日 **242 行**（含 13:00，东财旧口径是 241 行无 13:00），北证50 不返回成交额，故其「占两市」显示 —。

> 虚拟成交量（K 线页副图末根虚线柱）：按**昨日「同刻累计 ÷ 昨天全天」的真实比例**外推今日全天量，
> 而非同花顺 / 通达信的 `累计量 × 240 ÷ 已走分钟` 时间线性外推——后者假设全天成交均匀，
> A 股开盘半小时常占全天 10% 以上，早盘会明显高估。代码在 `KlinePage.jsx` 的 `virtualVolume`。

> 叠加品种：可选沪深300 / 创业板50 / 科创50 / 上证50，日 K 与分时**各自独立**选择。
> 个股价格与指数点位差两个数量级，故统一归一化为 `主序列起点价 × (叠加值 ÷ 叠加起点值)`，
> 起点重合后只看相对强弱。日 K 画成 K 线柱（`barGap:'-100%'` 与主 K 线同位置重叠，纵向自然错开），分时画成折线。

**图表手势（macOS 触控板）**

| 手势 | 行为 |
| --- | --- |
| 双指滑动 | 平移 K 线（速度由 `KlineChart.jsx` 的 `PAN_GAIN` 单一常量控制） |
| 双指捏合 | 缩放（浏览器把捏合伪装成 `ctrlKey` 的 wheel；ECharts `zoomOnMouseWheel: 'ctrl'`） |
| 按住拖动 | 平移 |
| 底部滑块 | 任意区间选择 |

> 注意：wheel 监听必须挂**捕获阶段**——zrender 对任何 wheel 都会 `stopPropagation`，冒泡阶段收不到事件。

> 页面展示侧不承载研究结论；研究结论一律落在文档研究侧（`doc/`）。

## 二、文档研究

**入口**：`doc/README.md` —— 项目地图、四层结构、任务路由（写主报告 / 财报跟踪 / 行业报告 / 更新知识库 / 算估值 / 成稿验证）与各流程步骤。

```
doc/README.md                 ← 文档研究总入口：四层结构 + 任务路由 + 流程 A—E
doc/研报/研报模板/             ← 方法层（合同）：主报告规范 / 财报跟踪规范 / 行业研究框架 / 成稿自检清单
doc/估值理论/                  ← 估值方法（统一模型 + 保险 / 银行两条例外）
doc/知识库/                    ← 领域知识（宏观 / 社会 / 行业 / 会计基础）+ 公司事实卡·口径卡·来源索引
doc/研报/公司/                 ← 输出层：主报告 + 财报跟踪 + 定期报告原文件
doc/研报/README.md             ← 申万分类索引 + 覆盖地图
```

要点（细则见 `doc/README.md` 与 `AGENTS.md`）：

- 四层结构：L1 方法层 → L2 领域知识 → L3 公司事实 → L4 输出层；引用方向单一，知识库永不引用报告。
- 路径约定：跨目录引用一律写**项目根相对路径**（如 `doc/知识库/宏观/`），禁止 `../../../` 相对链。
- 行业归属唯一数据源：`doc/研报/industry-map.json`，索引与校验由 `node tools/swIndustry.js` 生成。

## 三、共享底座（两侧通用）

| 目录 | 职责 | 说明 |
| --- | --- | --- |
| `api/` | 数据获取（外部数据源） | 东方财富 datacenter、腾讯行情等封装；报告取数、页面行情同源 |
| `tools/` | 纯计算 / 工具函数 | `valuation.js` 估值 CLI、`pdf2text.js` PDF 提取、`swIndustry.js` 分类校验、`chart.js` 研报图表生成 |

边界：`api/` = 取外部数据，`tools/` = 纯计算；估值计算不写进 `api/`。项目约定全文见 `AGENTS.md`。

### 研报图表生成（`tools/chart.js`）

**一切带坐标轴、带数值的图必须用本工具画，不用 AI 生图**——AI 生成图会编造数值，只能做插画封面。

```
npm run chart -- <spec.json>          # 按 spec 出图（输出路径见 spec.output）
npm run chart -- <spec.json> --svg    # 另存同名 .svg（矢量，可无损缩放）
```

管线是 `spec JSON → ECharts SSR（SVG）→ resvg 光栅化 → PNG`，**纯 Node**，不需要 Python / 浏览器。
**数据与图片分两个目录放**，数据改了改 spec 重跑即可，图永远可复现：

```
doc/知识库/行业/<行业>/图表/数据/<图名>.spec.json   ← spec（数据源）
doc/知识库/行业/<行业>/图表/图片/<图名>.png          ← 成品（只出 PNG，不产 SVG）
```

spec 的 `"output"` 字段指向 `图表/图片/`。

spec 结构（`panels[]` 每项 = 一个子图，多子图自动均分纵向空间）：

```json
{
  "title": "总标题", "subtitle": "数据口径 / 来源",
  "width": 1500, "height": 980, "scale": 2,
  "output": "doc/知识库/行业/<行业>/图表/图片/<图名>.png",
  "panels": [{
    "title": "① 挖掘机单月销量同比",
    "categories": ["1月", "2月"],
    "yLabel": "同比 %",
    "valueFormat": { "suffix": "%", "showSign": true, "decimals": 0 },
    "labelFormat": { "suffix": "%", "showSign": true, "decimals": 1 },
    "series": [
      { "name": "国内销量", "type": "line", "data": [61.4, -42.0] },
      { "name": "出口销量", "type": "bar", "data": [40.5, 37.2] }
    ],
    "markArea": [{ "from": "7月", "to": "10月", "label": "7—10 月掉档" }],
    "markLine": [{ "y": 10, "label": "证伪阈值 10%", "color": "#c0392b" }]
  }]
}
```

三条已踩过坑的纪律，工具已内置：

1. **负值柱的标签逐点定位**——整条 series 设 `position:'top'` 时负值标签会压在 y=0 轴上，工具改按符号逐点给 `top`/`bottom`；
2. **y 轴范围交给 ECharts 自动算**——手写 `yMin/yMax` 会破坏它的整数刻度算法（产出 -54%/+74% 这类刻度）；确需固定时再显式给；
3. **布局用像素、不用 CSS `calc()`**——ECharts 的 title / legend 不认 `calc()`，混用会让子图标题全部回落到顶部。
