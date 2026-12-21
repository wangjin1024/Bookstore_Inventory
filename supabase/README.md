# Supabase 数据库（schema `bookstore`）

书店系统和同一个 Supabase 项目里的其他应用共用一个数据库，所有对象都放在独立的 `bookstore` schema 中，不占用 `public`。

## 文件

| 文件 | 内容 |
| --- | --- |
| `migrations/20261213000100_bookstore_schema.sql` | 枚举类型与全部表 |
| `migrations/20261213000200_bookstore_security.sql` | 身份辅助函数、数据保护触发器、GRANT、RLS 策略 |
| `migrations/20261213000300_bookstore_functions.sql` | 计价视图与业务 RPC（卖书、作废、会费、借书、还书、入库、汇率） |
| `migrations/20261213000400_bookstore_storage.sql` | 存储桶 `bookstore-receipts`、`bookstore-assets` 及其策略 |
| `migrations/20261213000500_bookstore_self_signup.sql` | 自助注册开店、平台审核；平台管理员不再能访问书店数据 |
| `migrations/20261213000600_bookstore_platform_disable.sql` | 平台管理员停用 / 启用书店（须填原因） |
| `migrations/20261214000100_bookstore_loan_due_cap.sql` | 需求变更：应还日期不晚于会员到期日（替换 `lend_books`） |
| `migrations/20261220000100_bookstore_cny_list_price.sql` | 需求变更：人民币标价 × 内部新币转化率定价；人民币收款按当日汇率到分（D21） |
| `migrations/20261221000100_bookstore_last_active.sql` | 平台管理员看到每家书店最近一次使用时间（登录或打开系统） |
| `functions/bookstore-admin/` | Edge Function：店长为本店创建店员账号、重置店员密码 |
| `functions/bookstore-isbn/` | Edge Function：按 ISBN 从国家图书馆查书名、作者、出版社（免费，可选） |
| `tests/` | 本地测试：模拟 Supabase 环境 + 冒烟测试 |

## 部署到现有项目

### 1. 执行迁移

在 Supabase 控制台的 **SQL Editor** 中，按文件名顺序逐个粘贴执行全部迁移文件。也可以用 psql 连接数据库执行：

```bash
for f in supabase/migrations/*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done
```

已经执行过前四个迁移的项目，再按顺序执行 `20261213000500_bookstore_self_signup.sql` 和 `20261213000600_bookstore_platform_disable.sql`：原有书店自动视为“已审核通过”，照常使用。已经执行过 0500 的，只需再执行 0600。

> 注意：如果同一项目里的另一个应用是用 Supabase CLI（`supabase db push`）管理迁移的，**不要**在本仓库对该项目执行 `supabase db push`。CLI 会对比远端的迁移历史，发现另一个应用的迁移不在本地，从而报错或要求修复历史。直接用 SQL Editor 或 psql 执行最稳妥。

### 2. 把 schema 暴露给 API

控制台进入项目的 API 设置（Data API），在 **Exposed schemas** 中加入 `bookstore` 并保存。不加的话，前端调用会报 schema 不存在。

### 3. 开启注册（Authentication 设置）

任何人都可以在登录页点「注册并开店」，自己注册账号并提交开店申请。需要在控制台确认：

- **Authentication → Sign In / Providers → Email**：开启 **Allow new users to sign up**（允许新用户注册）。
  - **Confirm email** 开启时：注册后先收到确认邮件，点链接后登录，系统会带出注册时填写的书店资料，再提交申请。
  - 关闭时：注册后直接登录并提交申请。
  - 注意：这是整个 Supabase 项目的设置，同一项目里的其他应用也会受影响。
- **Authentication → URL Configuration**：Site URL 填前端地址（如 `https://xxx.vercel.app`），并把 `https://xxx.vercel.app/**` 加入 Redirect URLs。确认邮件、找回密码邮件里的链接会跳回这里。
- Supabase 自带的邮件服务每小时只能发很少几封，正式使用建议在 **Authentication → Emails → SMTP Settings** 配置自己的邮件服务。

### 4. 初始化平台管理员

平台管理员**只能审核开店申请**（通过 / 驳回）和**停用 / 重新启用已通过的书店**，看不到也不能进入任何书店，不能读写书籍、会员、收款、凭据文件，也不能为书店建账号或重置密码。

先在 **Authentication → Users → Add user** 创建账号，然后在 SQL Editor 执行。平台管理员账号不能开店；运营方自己也想开店的话，用另一个邮箱注册申请：

```sql
insert into bookstore.staff (id, name, role, must_change_password)
select id, '平台管理员', 'super_admin', false
from auth.users where email = '你的邮箱';
```

平台管理员登录后只有「开店审核」一个页面：审核待审核的申请；在“已通过”里可以停用书店（必须填写原因，该店人员登录后会看到）或重新启用。停用后该店所有人员都不能使用，数据保留。

### 5. 部署 Edge Function `bookstore-admin`（店长添加店员用）

前端用的是公开的 anon key，不能替别人创建登录账号。`functions/bookstore-admin` 用 service role 代为完成“创建 Auth 账号 + 写入 `bookstore.staff`”，以及重置店员密码。只有已审核通过的书店的店长可以调用，且只能管理本店店员；平台管理员不能调用。

二选一部署：

- **控制台**：Edge Functions → Deploy a new function → Via Editor → 名称填 `bookstore-admin`，把 `functions/bookstore-admin/index.ts` 的内容整段粘贴进去 → Deploy。部署后进入函数的设置（Details），**关闭 Verify JWT** 并保存。
- **CLI**：`supabase functions deploy bookstore-admin --no-verify-jwt --project-ref <项目 ref>`。只部署这一个函数，不影响数据库迁移，也不影响另一个应用的函数。

函数会自动读取 Supabase 提供的 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`，不需要另外配置密钥。

为什么关闭 Verify JWT：网关的 JWT 校验会拦下浏览器的跨域预检请求，而且与新版密钥（publishable key / 新的 JWT 签名密钥）不兼容，前端只会看到“无法连接服务端函数”。函数内部已经自己校验登录（`auth.getUser`）和权限（`bookstore.staff` 角色），关闭网关校验是安全的。

部署后，店长在「设置 → 人员与账号」里添加店员，系统生成临时密码。
如果邮箱在同一项目里已有账号（例如另一个应用的用户），函数会直接给它开通书店权限，不改它原来的密码。
店长本人忘记密码时，在登录页点「忘记密码」通过邮件重置。

没有部署这个函数时，也可以手动开店员账号：在控制台 **Authentication → Add user** 创建账号，再在 SQL Editor 新增一条 `bookstore.staff`（`id` 为该用户 ID，`store_id` 为书店 ID，`role` 为 `staff`）。

### 6. 部署 Edge Function `bookstore-isbn`（可选：中文书自动填写书目）

录入新书时，系统按 ISBN 自动填写书名、作者、出版社。Google Books、Open Library 收录的中文书很少，这个函数改从**中国国家图书馆联机目录**（opac.nlc.cn）查询，免费、不需要 key。

- 部署方式同上：控制台新建名为 `bookstore-isbn` 的函数，粘贴 `functions/bookstore-isbn/index.ts` → Deploy → **关闭 Verify JWT**；或 `supabase functions deploy bookstore-isbn --no-verify-jwt --project-ref <项目 ref>`。
- 前端对 978-7 开头（中国大陆出版）的书先查国图，查不到再查 Google Books、Open Library；其他书反过来。函数没部署或查询失败时自动跳过，不影响录书。
- 只有已登录用户能调用，避免被当成公开代理。
- 国图没有公开 API，函数解析的是网页查询结果：网页改版、访问受限或速度慢时会查不到（单次最多等 25 秒）。国图对海外服务器常常很慢，页面显示「国图网站 25 秒内没有响应」时就是这种情况。请只在录入新书时按需查询，不要批量抓取。

部署后可以在浏览器里登录书店系统，进入「书籍 → 新增」，输入一本中文书的 ISBN（如 9787506365437）看能否自动填写。

## 权限模型

- `anon` 对 `bookstore` 没有任何权限。
- 任何已登录用户都可以调用 `apply_for_store` 申请开店（每个账号只能有一家书店），申请人成为该店店长；书店为“待审核”状态，审核通过前不能访问任何数据。
- 已登录用户只有在 `bookstore.staff` 中、状态为 `active`、且所属书店**已审核通过**、未停用时才能访问数据。同项目其他应用的用户虽然在同一个 `auth.users` 里，也看不到任何书店数据。
- 店长、店员只能访问本店数据。
- 平台管理员只能通过 `list_store_applications` 查看开店申请资料（书店名、地址、电话、申请说明、申请人姓名和邮箱、启用状态、最近使用时间），通过 `review_store_application` 审核，通过 `set_store_status` 停用 / 启用；对所有书店的表、视图、其他 RPC、存储文件都没有权限。
- 书店的启用状态、审核状态、人员的角色和所属书店，客户端都不能直接修改。
- 只有店长可以：改书店设置、维护会费方案、手动调整会员有效期、作废销售单、添加店员。
- 店员不能修改已有书籍的价格。
- 库存数量、收款、销售、借阅记录不能由客户端直接写，只能通过下面的 RPC 修改，从而保证原子性、防止超卖超借。

## 前端用法

```js
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  db: { schema: 'bookstore' },
})

// 书籍列表（含人民币价、会员价、可用数）
const { data: books } = await supabase
  .from('book_prices')
  .select('*')
  .or(`isbn13.eq.${code},title.ilike.%${keyword}%`)

// 扫码卖书：先上传凭据，再提交
const path = `${storeId}/${crypto.randomUUID()}.jpg`
await supabase.storage.from('bookstore-receipts').upload(path, file)
const { data: sale, error } = await supabase.rpc('create_sale', {
  p_store: storeId,
  p_currency: 'SGD',                    // 或 'CNY'
  p_items: [{ book_id: bookId, qty: 1 }],
  p_method: 'paynow',                   // paynow / bank_transfer / wechat / alipay / cash / other
  p_amount_received: 70,                // 可省略，省略时等于应收；多付部分记为小费
  p_member: memberId,                   // 可省略
  p_reference_no: 'PN-889',
  p_proof_paths: [path],                // 现金可为空数组
})
// sale = { sale_no, total, tip, member_price_applied, ... }

// 查看凭据：生成 10 分钟有效的临时链接
const { data } = await supabase.storage.from('bookstore-receipts').createSignedUrl(path, 600)
```

### RPC 一览

| 函数 | 用途 | 权限 |
| --- | --- | --- |
| `set_today_rate(p_store, p_sgd_to_cny)` | 录入今日汇率 | 店长、店员 |
| `receive_stock(p_book, p_qty, p_cost_price?, p_note?)` | 入库 | 本店管理员 |
| `adjust_stock(p_book, p_change, p_reason)` | 盘点、损坏等调整（必须填写原因） | 本店管理员 |
| `create_sale(...)` | 扫码卖书，服务端计价、扣库存、记收款与凭据 | 本店管理员 |
| `void_sale(p_sale, p_reason)` | 作废销售单，库存加回 | 店长 |
| `purchase_membership(p_member, p_plan, p_currency, p_method, ...)` | 开卡、续期并收会费 | 本店管理员 |
| `lend_books(p_member, p_book_ids, p_method?, ...)` | 借书：校验有效期、上限、逾期，收押金 | 本店管理员 |
| `return_loan(p_loan, p_refund_method?, p_deduct?, p_deduct_reason?, p_lost?, ...)` | 还书：退还、扣除押金或标记丢失 | 本店管理员 |
| `apply_for_store(p_store_name, p_owner_name, p_address?, p_phone?, p_note?)` | 申请开店；被驳回后用它修改并重新提交 | 任何已登录用户 |
| `my_store_application()` | 自己所属书店的审核状态、驳回原因 | 已登录用户 |
| `list_store_applications(p_status?)` | 开店申请列表（只有申请资料、启用状态和该店任意人员最近一次登录 / 打开系统的时间） | 平台管理员 |
| `touch_last_active()` | 记录当前人员正在使用系统（前端打开、切回页面时自动调用，5 分钟内重复调用不写入） | 店长、店员 |
| `review_store_application(p_store, p_approve, p_note?)` | 通过 / 驳回（驳回须填原因） | 平台管理员 |
| `set_store_status(p_store, p_active, p_reason?)` | 停用（须填原因）/ 重新启用已通过的书店 | 平台管理员 |

### 视图

| 视图 | 用途 |
| --- | --- |
| `book_prices` | 书籍 + 人民币价、会员价、押金、可用数 |
| `member_overview` | 会员 + 状态（active / expired / no_membership / disabled）、在借数、逾期数、未退押金 |
| `loan_overview` | 借阅 + 书名、会员、是否逾期、逾期天数 |
| `daily_payment_summary` | 按书店当地日期、类型、币种、收款方式汇总（不含已作废） |

## 本地测试

需要本地 PostgreSQL 15 及以上，并能以超级用户连接：

```bash
bash supabase/tests/run_local.sh
```

脚本会新建数据库 `bookstore_test`，先执行 `tests/stub_supabase.sql`（模拟 Supabase 的角色、`auth.uid()` 和 storage 表），再执行全部迁移和 `tests/smoke_test.sql`。最后输出 `ALL TESTS PASSED` 即全部通过。`stub_supabase.sql` 只用于本地，不要在 Supabase 上执行。
