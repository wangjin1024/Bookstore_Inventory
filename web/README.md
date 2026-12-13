# 书店管家 · 前端

React + Vite + TypeScript，数据全部来自 Supabase（schema `bookstore`）。同一套页面适配手机（底部标签栏）、平板（左侧图标栏）和电脑（侧边菜单）。

## 本地运行

```bash
cd web
cp .env.example .env        # 填入 Supabase 项目的 URL 和 anon key
npm install
npm run dev                 # http://localhost:5173
```

`.env` 里的两个值在 Supabase 控制台 **Project Settings → API** 中可以找到：

```
VITE_SUPABASE_URL=https://xxxxxxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJhbGciOi...
```

anon key 是公开密钥，可以放在前端；**不要**把 service role key 放进前端或提交到仓库。

使用前请先完成 `supabase/README.md` 里的数据库步骤（执行迁移、开放 `bookstore` schema、建平台管理员、部署 `bookstore-admin` 函数）。

## 摄像头扫码需要 HTTPS

浏览器只在 HTTPS（或 localhost）下允许网页使用摄像头。用手机测试本地开发版时，`http://电脑IP:5173` 打不开摄像头，可以：

- 部署到 Vercel / Netlify / Cloudflare Pages（自带 HTTPS），或
- 用扫码枪 / 手动输入 ISBN（输入框支持键盘式扫码枪，扫完自动回车）。

## 部署

构建命令 `npm run build`，输出目录 `dist`，根目录选 `web`。环境变量填 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_ANON_KEY`。

- **Vercel**：导入仓库 → Root Directory 选 `web` → 添加环境变量 → Deploy。`vercel.json` 已配置单页应用路由。
- **Netlify / Cloudflare Pages**：同样设置根目录和环境变量；`public/_redirects` 已配置单页应用路由。

部署后，在 Supabase 控制台 **Authentication → URL Configuration** 把站点地址加入 Site URL / Redirect URLs。

## 页面

| 路径 | 页面 | 说明 |
| --- | --- | --- |
| `/` | 首页 | 今日书款、会费、小费；逾期名单；未退押金；低库存 |
| `/cashier` | 扫码收银 | 扫书 + 扫会员卡 → 自动计价（新币 / 人民币、会员价）→ 收款方式、实收（多付记小费）、凭据 → 提交 |
| `/loans` | 借书 / 还书 / 在借列表 | 借书检查有效期、上限、逾期并收押金；还书可正常退押金、损坏扣押金、登记丢失 |
| `/books` | 书籍与库存 | 搜索、扫码查书、筛选低库存 / 有借出 / 下架，导出 CSV |
| `/books/new`、`/books/:id` | 新增 / 编辑书籍 | 扫 ISBN 自动填书目；人民币价自动换算或手动定价；入库、盘点调整、库存变动记录 |
| `/members` | 会员 | 全部、30 天内到期、已过期、逾期未还（附电话）、押金台账，导出 CSV |
| `/members/new`、`/members/:id/edit` | 新增 / 编辑会员 | 可沿用实体卡号；保存后直接开卡收会费 |
| `/members/:id` | 会员详情 | 电子会员卡（条码 + 二维码，可存图、打印）、续期、在借、收付记录 |
| `/records` | 收款记录与每日汇总 | 按日期查看，凭据大图，店长核对、作废销售，导出 CSV |
| `/settings` | 书店设置 | 今日汇率、书店资料、会员折扣、借阅规则、会费方案、人员与账号 |
| `/platform` | 平台管理 | 平台管理员创建书店和店长账号、停用书店、进入任一书店 |

## 权限

| 操作 | 平台管理员 | 店长 | 店员 |
| --- | --- | --- | --- |
| 收银、借还书、录书、入库、登记会员、开卡续期 | ✓ | ✓ | ✓ |
| 修改已有书籍的价格 | ✓ | ✓ | — |
| 录入汇率、改书店设置、会费方案、作废销售、核对收款 | ✓ | ✓ | — |
| 手动改会员有效期 | ✓ | ✓ | — |
| 添加店员、重置店员密码 | ✓ | ✓ | — |
| 创建书店、添加店长 | ✓ | — | — |

这些限制在数据库（RLS、触发器、RPC）里强制执行，前端只是隐藏或禁用按钮。

## 计价说明

界面上的价格是预览；提交时由数据库函数重新计算，以服务端为准（两者不一致时会提示）。

- 人民币价 = 新币价 × 当日汇率，向下取整到 1 元；单本书可手动定价。
- 会员价 = 售价 × 会员折扣；新币按设置取整到 1 分 / 5 分 / 1 角，人民币向下取整。标记“不参与会员折扣”的书按原价。
- 过期或停用的会员按原价计算。
- 实收多于应收的部分记为小费，在每日汇总中单列。
