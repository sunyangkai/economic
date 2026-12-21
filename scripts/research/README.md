# A 股投研命令

从仓库根执行。用 Node.js 22.13 或更高版本。工作流由 `doc/README.md` 组织，CLI 只取数、计算、定位原文和更新已确认资料。

```bash
npm run research -- prepare 002415.SZ
npm run research -- overview 海康威视 --years 5
npm run research -- quarterly 002415 --quarters 12
npm run research -- cashflow 002415.SZ --mode ttm --quarters 8
npm run research -- compare 002415.SZ 002236.SZ
npm run --silent research -- profit-bridge 002415.SZ --format json
```

- 代码可带市场后缀。简称先查映射，再通过公告和行情核对；有歧义就用代码。`prepare` 并行检查年报、事件候选、五年三表、最近两季、股东和行情。各项独立报错，不能把局部成功当成资料齐全。
- 默认 Markdown；机器读取用 `npm run --silent research -- ... --format json`。查询支持 `--view summary|detail|raw`：摘要按主题选择字段或限制行数，明细展开，原始视图保留字段及缺项。三表 raw 为通过检查的原始累计与期末数据，含前置期，不是计算后的单季表。比较仅提供摘要、明细。年报、写回命令不接收 `--view`。
- 只读命令不写资料。仅 `annual download` 和 `events update` 写入 `data/公司/`。不创建数据库、接口缓存、底稿或进度文件。缺项或冲突回查官方披露；金融企业和特殊口径须自行确认适用性。

## 年报

```bash
npm run research -- annual status 002415.SZ
npm run research -- annual download 002415.SZ
npm run research -- annual toc 002415.SZ
npm run research -- annual read 002415.SZ business,model,segment,accounting
npm run research -- annual search 002415.SZ 收入确认 --pages 60-190 --limit 6 --context 180
npm run research -- annual pages 002415.SZ 31-33
npm run --silent research -- annual view 002415.SZ 31 > /tmp/annual-page-31.png
```

`status` 对照本地原件和公告候选，可传 `--as-of YYYY-MM-DD` 查当日可见公告，但本地文件始终是当前版本。`download` 只替换经主体、年份、中文全文核对的新文件；`--year YYYY` 仅断言最新年份，不回退下载旧版。未确认修订、身份或分页完整性时保留旧件并标明缺口。年报阅读走本地文件，先核版本再引用。

`toc` 汇总书签和从目录、正文识别的标题；`page` 为 PDF 物理页，`printed` 为能识别的印刷页或页标签。`pages` 按物理页读取，`view` 向标准输出写单页 PNG，查看后清理临时文件。`search`、`read` 接受逗号分隔的词，默认分别返回最多 12 段、两侧各 140 字。未命中不能推定未披露。表格错位或无文本层看原页。

主题：`business industry model advantage operation product production customer supplier rd outlook plan risk governance management dividend audit accounting segment`，也可直接给中文关键词。

## 事件增量

1. `npm run --silent research -- events 002415.SZ --view detail --format json` 返回公告 `notices`、公司大事 `events`、网络补查范围 `web` 与未完事项 `open`。首次回溯五年，随后各来源回看七天。对仍影响当前判断的早期事项另追溯。摘要截断时不提供确认摘要值。
2. AI 逐项核对原文，并按范围联网补漏，重点复核未完事项。用稳定 `id` 合并计划、实施与结果。更新事实要区分发生日 `date` 和披露日 `publishedAt`；项目状态为进行中、已完成或已终止。用相同来源 URL 和发生日订正对应事实，同日同源的多个事实合并为一条。
3. 把下列结构通过标准输入交给 `npm run --silent research -- events update 002415.SZ`。示意值须替换；顶层日期为北京时间当天。`reviewed` 只列已完整审核的来源，接口来源传回各自 `digest`，程序重查一致才推进。`web: true` 表示已实际补查，不保证穷尽。不能确认的来源省略；单独提交已核实事实可省略 `reviewed`，审核后无新增可传空事件数组。

```json
{
  "code": "002415.SZ",
  "date": "YYYY-MM-DD",
  "reviewed": { "notices": "公告批次摘要", "events": "大事批次摘要", "web": true },
  "events": [{
    "id": "事项唯一标识",
    "title": "事项名称",
    "category": "回购",
    "status": "进行中",
    "updates": [{
      "date": "YYYY-MM-DD",
      "publishedAt": "YYYY-MM-DD",
      "fact": "本次已核实的事实与单位",
      "source": "原文标题和公告编号",
      "url": "https://example.org/disclosure.pdf"
    }]
  }]
}
```

## 公司数据

命令后接公司代码。接口字段使用各来源原口径，单位不明时回到官方文件，不跨源拼接。

| 命令 | 范围和限制 |
| --- | --- |
| `info`、`segments` | 公司概况、主营构成，分部披露回查年报 |
| `quote`、`holders` | 行情时点与单位、户数和前十大股东及流通股东，股东百分数按接口原值 |
| `indicators` | 独立展示东财主要财务指标；`--period 年报`，也支持一季报、中报、三季报。禁止混入三表 |
| `dividend`、`buyback`、`shares` | 分红报告期、回购明细、股本变动。区分预案、实施、实际支付和注销 |
| `financing` | 按标题筛选融资公告候选，非实际融资金额汇总，需查发行结果 |
| `valuation-history` | 历史市场估值读数，不推演未来价格 |
| `estimates` | 机构预测原始记录，仅供独立判断形成后对照，非预测工具 |

分红、回购、股本、融资、历史估值支持 `--from YYYY-MM-DD --to YYYY-MM-DD`，默认近五年；按各自记录日期筛选，不是历史信息快照。新接入的外部字段和覆盖范围待联调，遇到缺列、分页异常或空结果须改查原始披露。

## 历史财务

- `overview` 概览、`quarterly` 单季、`profitability` 盈利、`profit-bridge` 同比利润归因、`balance` 资产负债、`working` 营运资本、`cashflow` 现金流、`returns` 回报、`allocation` 资本配置、`alerts` 复核线索、`compare` 共同期间样本比较。
- 默认 `--mode fy --years 5`，按已披露年度取数；指定 `--quarters` 默认单季，`--mode quarter|ttm|ytd` 默认 12 期。`quarterly` 固定单季。`--as-of` 限制可用披露日，不能恢复接口不再提供的历史版本。缺期不跳期差分，无法确认币种、期间或三表关系时停用相关数据。
- 计算结果金额元、比率小数、天数按实际期间。单季取累计差，TTM 取去年全年加本年累计减上年同期，余额取期末，不差分 EPS。多年净现比用合并现金与合并净利的同窗合计计算。分母非正或极小不算比率，跨零看增减额，经济上接近零的基数还需人工判断。利润归因不隐藏残差。比较的整体净利率用合计数相除，另列中位数，不推断行业总量。
- 营运资本简式为应收账款和存货减应付账款及合同负债。经营资本再加固定资产与在建工程。NOPAT 以营业利润加财务费用按有效税率税后化；期间经营 ROIC 用平均资本，不年化。ROIIC 从窗口首年起至少跨三年才估算。上述均为历史筛查口径，不能替代年报调整或模型的 `ROIC_own`。
- 预测、资本规划、情景与风险解释由 AI 综合撰写。只在 `doc/估值理论/估值模型.mdx` 适用时调用 `tools/valuation.js` 的 `calculateValuation()`，不另存参数档案。
