-- Allow up to 25,000 points on a task (it was 1,000).
-- Safe to run more than once; no task is changed.

alter table public.tasks drop constraint if exists tasks_points_check;
alter table public.tasks add constraint tasks_points_check check (points between 1 and 25000);
