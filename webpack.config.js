import path from 'node:path';
import { fileURLToPath } from 'node:url';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeSlug from 'rehype-slug';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default (env = {}, argv = {}) => {
  const isProd = argv.mode === 'production';

  return {
    entry: './src/index.jsx',
    output: {
      path: path.resolve(__dirname, 'dist'),
      filename: isProd ? '[name].[contenthash:8].js' : '[name].js',
      publicPath: 'auto',
      clean: true,
    },
    resolve: {
      extensions: ['.js', '.jsx'],
    },
    module: {
      rules: [
        {
          test: /\.jsx?$/,
          exclude: /node_modules/,
          use: {
            loader: 'babel-loader',
            options: {
              cacheDirectory: true,
              presets: [
                ['@babel/preset-env', { targets: 'defaults' }],
                ['@babel/preset-react', { runtime: 'automatic' }],
              ],
            },
          },
        },
        {
          // doc/ 下的文档：源文件是 .mdx（Markdown + 少量原生标签），构建期编译成 React 组件。
          // 不产出、不提交 HTML 副本；样式由 src/doc.css 统一负责。
          test: /\.mdx$/,
          use: [
            {
              loader: 'babel-loader',
              options: {
                cacheDirectory: true,
                presets: [
                  ['@babel/preset-env', { targets: 'defaults' }],
                  ['@babel/preset-react', { runtime: 'automatic' }],
                ],
              },
            },
            {
              loader: '@mdx-js/loader',
              options: {
                remarkPlugins: [remarkGfm, remarkMath],
                rehypePlugins: [rehypeKatex, rehypeSlug],
              },
            },
          ],
        },
        {
          test: /\.css$/,
          use: ['style-loader', 'css-loader'],
        },
        {
          // KaTeX 公式字体（katex.min.css 通过 url() 引用）
          test: /\.(woff2?|ttf|otf)$/,
          type: 'asset/resource',
        },
      ],
    },
    plugins: [
      new HtmlWebpackPlugin({
        template: './public/index.html',
        title: '数据站台',
        // favicon 交给插件处理：它会负责把文件拷进 dist（手写 <link> 只会得到 404）
        favicon: './public/favicon.svg',
        minify: isProd && { collapseWhitespace: true, removeComments: true },
      }),
    ],
    devServer: {
      port: 5180,
      host: '127.0.0.1',
      hot: true,
      open: false,
      // 行情（K 线 / 分时）走腾讯，响应头带 access-control-allow-origin: *，浏览器可直连。
      // 国家队 ETF 页（#/etf）的两类份额数据都没有 CORS，必须走代理并由代理补 Referer：
      //   /sina-fund → 新浪 hq.sinajs.cn（当前总份额，一次批量 14 只；缺 Referer 直接 403）
      //   /em-fund   → 天天基金 fundf10（报告期份额历史；缺 Referer 返回 404）
      //   /sse-query → 上交所 query.sse.com.cn（逐日 ETF 规模快照，可指定历史日期）
      proxy: [
        // 当前总份额（一次批量拿 14 只）：新浪基金信息 _i，需 Referer，缺了直接 403
        {
          context: ['/sina-fund'],
          target: 'https://hq.sinajs.cn',
          changeOrigin: true,
          pathRewrite: { '^/sina-fund': '' },
          headers: { Referer: 'https://finance.sina.com.cn/' },
          onProxyReq: (proxyReq) => {
            proxyReq.setHeader('Referer', 'https://finance.sina.com.cn/');
          },
        },
        // 逐日份额（9/30 以来）：上交所 ETF 规模按日快照，无 CORS，需 Referer
        {
          context: ['/sse-query'],
          target: 'http://query.sse.com.cn',
          changeOrigin: true,
          pathRewrite: { '^/sse-query': '' },
          headers: { Referer: 'http://www.sse.com.cn/' },
          onProxyReq: (proxyReq) => {
            proxyReq.setHeader('Referer', 'http://www.sse.com.cn/');
          },
        },
        // 报告期份额历史（季度口径，用于环比与走势）：东财基金档案，缺 Referer 返回 404
        {
          context: ['/em-fund'],
          target: 'https://fundf10.eastmoney.com',
          changeOrigin: true,
          pathRewrite: { '^/em-fund': '' },
          headers: { Referer: 'https://fundf10.eastmoney.com/' },
          onProxyReq: (proxyReq) => {
            proxyReq.setHeader('Referer', 'https://fundf10.eastmoney.com/');
          },
        },
      ],
    },
    devtool: isProd ? false : 'eval-cheap-module-source-map',
    // ECharts（按需引入后）+ React 的单包体积约 800KB，属该技术栈的合理量级；
    // 阈值设在此之上，超过则视为回归告警。
    performance: { hints: isProd ? 'warning' : false, maxAssetSize: 900 * 1024, maxEntrypointSize: 900 * 1024 },
    stats: 'minimal',
  };
};
