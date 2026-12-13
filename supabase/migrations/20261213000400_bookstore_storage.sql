-- 书店存货管理系统 · 文件存储
--
-- 两个私有存储桶，文件路径一律以书店 ID 开头：<store_id>/<文件名>
--   bookstore-receipts：收款凭据（转账截图），上传后不可修改、不可删除
--   bookstore-assets  ：书籍封面、书店 Logo、收款码
-- 前端用 createSignedUrl() 生成临时链接查看，不公开访问。
-- 策略名都带 bookstore_ 前缀，避免与同项目其他应用的 storage 策略冲突。

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('bookstore-receipts', 'bookstore-receipts', false, 10485760,
   array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']),
  ('bookstore-assets', 'bookstore-assets', false, 5242880,
   array['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml'])
on conflict (id) do nothing;

-- 路径第一段是否是当前用户可访问的书店
create or replace function bookstore.can_access_storage_path(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select bookstore.is_super_admin()
      or split_part(p_name, '/', 1) = bookstore.my_store_id()::text
$$;
revoke execute on function bookstore.can_access_storage_path(text) from public, anon;
grant execute on function bookstore.can_access_storage_path(text) to authenticated, service_role;

-- 收款凭据：本店可上传、查看；不可修改、删除
create policy bookstore_receipts_select on storage.objects for select to authenticated
  using (bucket_id = 'bookstore-receipts' and bookstore.can_access_storage_path(name));
create policy bookstore_receipts_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'bookstore-receipts' and bookstore.can_access_storage_path(name));

-- 图片资源：本店可上传、查看、替换、删除
create policy bookstore_assets_select on storage.objects for select to authenticated
  using (bucket_id = 'bookstore-assets' and bookstore.can_access_storage_path(name));
create policy bookstore_assets_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'bookstore-assets' and bookstore.can_access_storage_path(name));
create policy bookstore_assets_update on storage.objects for update to authenticated
  using (bucket_id = 'bookstore-assets' and bookstore.can_access_storage_path(name))
  with check (bucket_id = 'bookstore-assets' and bookstore.can_access_storage_path(name));
create policy bookstore_assets_delete on storage.objects for delete to authenticated
  using (bucket_id = 'bookstore-assets' and bookstore.can_access_storage_path(name));
