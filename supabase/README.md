# Supabase 数据库（schema `bookstore`）

书店系统和同一个 Supabase 项目里的其他应用共用一个数据库，所有对象都放在独立的 `bookstore` schema 中，不占用 `public`。

## 文件

| 文件 | 内容 |
| --- | --- |
| `migrations/20261213000100_bookstore_schema.sql` | 枚举类型与全部表 |
| `migrations/20261213000200_bookstore_security.sql` | 身份辅助函数、数据保护触发器、GRANT、RLS 策略 |
| `migrations/20261213000300_bookstore_functions.sql` | 计价视图与业务 RPC（卖书、作废、会费、借书、还书、入库、汇率） |
| `migrations/20261213000400_bookstore_storage.sql` | 存储桶 `bookstore-receipts`、`bookstore-assets` 及其策略 |
| `migrations/20261214000100_bookstore_loan_due_cap.sql` | 需求变更：应还日期不晚于会员到期日（替换 `lend_books`） |
| `functions/bookstore-admin/` | Edge Function：创建店长 / 店员账号、重置密码 |
| `tests/` | 本地测试：模拟 Supabase 环境 + 冒烟测试 |

## 部署到现有项目

### 1. 执行迁移

在 Supabase 控制台的 **SQL Editor** 中，按文件名顺序逐个粘贴执行全部迁移文件。也可以用 psql 连接数据库执行：

```bash
for f in supabase/migrations/*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done
```

> 注意：如果同一项目里的另一个应用是用 Supabase CLI（`supabase db push`）管理迁移的，**不要**在本仓库对该项目执行 `supabase db push`。CLI 会对比远端的迁移历史，发现另一个应用的迁移不在本地，从而报错或要求修复历史。直接用 SQL Editor 或 psql 执行最稳妥。

### 2. 把 schema 暴露给 API

控制台进入项目的 API 设置（Data API），在 **Exposed schemas** 中加入 `bookstore` 并保存。不加的话，前端调用会报 schema 不存在。

### 3. 初始化平台管理员

先在 **Authentication → Users → Add user** 创建账号，然后在 SQL Editor 执行：

```sql
insert into bookstore.staff (id, name, role, must_change_password)
select id, '平台管理员', 'super_admin', false
from auth.users where email = '你的邮箱';
```

### 4. 部署 Edge Function `bookstore-admin`（创建账号用）

前端用的是公开的 anon key，不能创建登录账号。`functions/bookstore-admin` 用 service role 代为完成“创建 Auth 账号 + 写入 `bookstore.staff`”，以及重置密码。权限与数据库一致：平台管理员可为任何书店建店长、店员；店长只能为本店建店员。

二选一部署：

- **控制台**：Edge Functions → Deploy a new function → Via Editor → 名称填 `bookstore-admin`，把 `functions/bookstore-admin/index.ts` 的内容整段粘贴进去 → Deploy。部署后进入函数的设置（Details），**关闭 Verify JWT** 并保存。
- **CLI**：`supabase functions deploy bookstore-admin --no-verify-jwt --project-ref <项目 ref>`。只部署这一个函数，不影响数据库迁移，也不影响另一个应用的函数。

函数会自动读取 Supabase 提供的 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`，不需要另外配置密钥。

为什么关闭 Verify JWT：网关的 JWT 校验会拦下浏览器的跨域预检请求，而且与新版密钥（publishable key / 新的 JWT 签名密钥）不兼容，前端只会看到“无法连接服务端函数”。函数内部已经自己校验登录（`auth.getUser`）和权限（`bookstore.staff` 角色），关闭网关校验是安全的。

部署后，平台管理员在前端「书店列表 → 创建书店」时可以一并填写店长邮箱，系统生成临时密码；店长在「设置 → 人员与账号」里添加店员。
如果邮箱在同一项目里已有账号（例如另一个应用的用户），函数会直接给它开通书店权限，不改它原来的密码。

没有部署这个函数时，也可以手动开账号：在控制台 **Authentication → Add user** 创建账号，再在 SQL Editor 新增一条 `bookstore.staff`（`id` 为该用户 ID，`store_id` 为书店 ID，`role` 为 `owner` 或 `staff`）。

## 权限模型

- `anon` 对 `bookstore` 没有任何权限。
- 已登录用户只有在 `bookstore.staff` 中、状态为 `active`、且所属书店未停用时才能访问数据。同项目其他应用的用户虽然在同一个 `auth.users` 里，也看不到任何书店数据。
- 店长、店员只能访问本店数据；平台管理员可以访问所有书店。
- 只有店长可以：录入汇率、改书店设置、维护会费方案、手动调整会员有效期、作废销售单、添加店员。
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
| `set_today_rate(p_store, p_sgd_to_cny)` | 录入今日汇率 | 店长 |
| `receive_stock(p_book, p_qty, p_cost_price?, p_note?)` | 入库 | 本店管理员 |
| `adjust_stock(p_book, p_change, p_reason)` | 盘点、损坏等调整（必须填写原因） | 本店管理员 |
| `create_sale(...)` | 扫码卖书，服务端计价、扣库存、记收款与凭据 | 本店管理员 |
| `void_sale(p_sale, p_reason)` | 作废销售单，库存加回 | 店长 |
| `purchase_membership(p_member, p_plan, p_currency, p_method, ...)` | 开卡、续期并收会费 | 本店管理员 |
| `lend_books(p_member, p_book_ids, p_method?, ...)` | 借书：校验有效期、上限、逾期，收押金 | 本店管理员 |
| `return_loan(p_loan, p_refund_method?, p_deduct?, p_deduct_reason?, p_lost?, ...)` | 还书：退还、扣除押金或标记丢失 | 本店管理员 |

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
