create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  role text not null default 'seeker' check (role in ('seeker', 'owner', 'both')),
  profile_photo_url text,
  profile_photo_path text,
  created_at timestamptz not null default now()
);

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  legacy_id text,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  company text not null default 'Not specified',
  location text not null,
  job_type text not null check (length(btrim(job_type)) > 0),
  is_local boolean not null default false,
  salary text not null default '',
  description text not null,
  apply_method text not null check (apply_method in ('site', 'email', 'link')),
  apply_target text not null default '',
  created_at timestamptz not null default now()
);
alter table public.jobs add column if not exists legacy_id text;
alter table public.jobs add column if not exists is_local boolean not null default false;
alter table public.jobs alter column company set default 'Not specified';
alter table public.jobs drop constraint if exists jobs_job_type_check;
alter table public.jobs
  add constraint jobs_job_type_check check (length(btrim(job_type)) > 0);
create unique index if not exists jobs_legacy_id_unique on public.jobs (legacy_id);

create table if not exists public.applications (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  applicant_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  email text not null,
  phone text not null default '',
  resume text not null default '',
  experience text not null default '',
  message text not null,
  status text not null default 'New' check (status in ('New', 'Reviewed', 'Shortlisted', 'Approved')),
  created_at timestamptz not null default now(),
  unique (job_id, applicant_id)
);
alter table public.applications add column if not exists phone text not null default '';
alter table public.applications alter column resume set default '';
alter table public.applications add column if not exists experience text not null default '';
alter table public.applications drop constraint if exists applications_status_check;
alter table public.applications
  add constraint applications_status_check check (status in ('New', 'Reviewed', 'Shortlisted', 'Approved'));

create table if not exists public.job_posting_entitlements (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  job_posts_used bigint not null default 0 check (job_posts_used >= 0),
  premium_until timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.job_posting_entitlements (user_id, job_posts_used)
select profile.id, count(job.id)
from public.profiles as profile
left join public.jobs as job on job.owner_id = profile.id
group by profile.id
on conflict (user_id) do update
set job_posts_used = greatest(
  public.job_posting_entitlements.job_posts_used,
  excluded.job_posts_used
);

create table if not exists public.premium_subscriptions (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  checkout_reference text unique,
  paystack_customer_code text unique,
  paystack_subscription_code text unique,
  status text not null default 'pending' check (status in ('pending', 'active', 'cancelled')),
  updated_at timestamptz not null default now()
);
create table if not exists public.paystack_webhook_events (
  event_key text primary key,
  event_type text not null,
  created_at timestamptz not null default now()
);

create or replace function public.consume_job_post_entitlement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  entitled_user uuid;
begin
  update public.job_posting_entitlements
  set job_posts_used = job_posts_used + 1,
      updated_at = now()
  where user_id = new.owner_id
    and (premium_until > now() or job_posts_used < 5)
  returning user_id into entitled_user;

  if entitled_user is null then
    raise exception using
      errcode = 'P0001',
      message = 'PREMIUM_REQUIRED';
  end if;

  return new;
end;
$$;
drop trigger if exists consume_job_post_entitlement_before_insert on public.jobs;
drop trigger if exists consume_job_post_entitlement_after_insert on public.jobs;
create trigger consume_job_post_entitlement_after_insert
  after insert on public.jobs
  for each row execute procedure public.consume_job_post_entitlement();

create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    case
      when new.raw_user_meta_data ->> 'role' in ('seeker', 'owner', 'both')
        then new.raw_user_meta_data ->> 'role'
      else 'seeker'
    end
  )
  on conflict (id) do nothing;
  insert into public.job_posting_entitlements (user_id)
  values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists create_profile_after_signup on auth.users;
create trigger create_profile_after_signup
  after insert on auth.users
  for each row execute procedure public.create_profile_for_new_user();

alter table public.profiles enable row level security;
alter table public.jobs enable row level security;
alter table public.applications enable row level security;
alter table public.job_posting_entitlements enable row level security;
alter table public.premium_subscriptions enable row level security;
alter table public.paystack_webhook_events enable row level security;

drop policy if exists "Users can read their own job entitlement" on public.job_posting_entitlements;
create policy "Users can read their own job entitlement"
  on public.job_posting_entitlements for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.job_posting_entitlements from public, anon, authenticated;
grant select on public.job_posting_entitlements to authenticated;
revoke all on public.premium_subscriptions from public, anon, authenticated;
revoke all on public.paystack_webhook_events from public, anon, authenticated;
grant all on public.job_posting_entitlements, public.premium_subscriptions,
  public.paystack_webhook_events to service_role;

drop policy if exists "Authenticated users can read profiles" on public.profiles;
create policy "Authenticated users can read profiles"
  on public.profiles for select to authenticated using (true);
drop policy if exists "Users can update their profile" on public.profiles;
create policy "Users can update their profile"
  on public.profiles for update to authenticated using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists "Authenticated users can read jobs" on public.jobs;
create policy "Authenticated users can read jobs"
  on public.jobs for select to authenticated using (true);
drop policy if exists "Users can post jobs as themselves" on public.jobs;
create policy "Users can post jobs as themselves"
  on public.jobs for insert to authenticated with check (owner_id = (select auth.uid()));
drop policy if exists "Owners can update their jobs" on public.jobs;
create policy "Owners can update their jobs"
  on public.jobs for update to authenticated using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
drop policy if exists "Owners can delete their jobs" on public.jobs;
create policy "Owners can delete their jobs"
  on public.jobs for delete to authenticated using (owner_id = (select auth.uid()));

drop policy if exists "Applicants and owners can read applications" on public.applications;
create policy "Applicants and owners can read applications"
  on public.applications for select to authenticated
  using (
    applicant_id = (select auth.uid())
    or exists (
      select 1 from public.jobs
      where jobs.id = applications.job_id and jobs.owner_id = (select auth.uid())
    )
  );
drop policy if exists "Users can apply to other users site jobs" on public.applications;
create policy "Users can apply to other users site jobs"
  on public.applications for insert to authenticated
  with check (
    applicant_id = (select auth.uid())
    and status = 'New'
    and exists (
      select 1 from public.jobs
      where jobs.id = applications.job_id
        and jobs.owner_id <> (select auth.uid())
        and jobs.apply_method = 'site'
    )
  );
drop policy if exists "Owners can update applicant status" on public.applications;
create policy "Owners can update applicant status"
  on public.applications for update to authenticated
  using (
    exists (
      select 1 from public.jobs
      where jobs.id = applications.job_id and jobs.owner_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.jobs
      where jobs.id = applications.job_id and jobs.owner_id = (select auth.uid())
    )
  );
grant select, insert on public.applications to authenticated;
revoke update on public.applications from anon, authenticated;
grant update (status) on public.applications to authenticated;

insert into storage.buckets (id, name, public)
values ('profile-photos', 'profile-photos', true)
on conflict (id) do update set public = true;
insert into storage.buckets (id, name, public)
values ('getjob-site', 'getjob-site', true)
on conflict (id) do update set public = true;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'application-cvs',
  'application-cvs',
  false,
  5242880,
  array['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
)
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];

drop policy if exists "Profile photos are publicly readable" on storage.objects;
create policy "Profile photos are publicly readable"
  on storage.objects for select to public using (bucket_id = 'profile-photos');
drop policy if exists "Users can upload their own profile photos" on storage.objects;
create policy "Users can upload their own profile photos"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'profile-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists "Users can update their own profile photos" on storage.objects;
create policy "Users can update their own profile photos"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'profile-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'profile-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists "Users can delete their own profile photos" on storage.objects;
create policy "Users can delete their own profile photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'profile-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Applicants can upload their own CVs" on storage.objects;
create policy "Applicants can upload their own CVs"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'application-cvs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists "Applicants and job owners can read CVs" on storage.objects;
create policy "Applicants and job owners can read CVs"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'application-cvs'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or exists (
        select 1
        from public.applications as application
        join public.jobs as job on job.id = application.job_id
        where application.resume = storage.objects.name
          and job.owner_id = (select auth.uid())
      )
    )
  );
drop policy if exists "Applicants can delete their own uploaded CVs" on storage.objects;
create policy "Applicants can delete their own uploaded CVs"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'application-cvs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'jobs'
  ) then
    execute 'alter publication supabase_realtime add table public.jobs';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'applications'
  ) then
    execute 'alter publication supabase_realtime add table public.applications';
  end if;
end
$$;
