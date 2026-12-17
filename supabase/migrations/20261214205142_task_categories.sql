-- Task categories: an optional group heading on each task.
-- Safe to run more than once. Existing tasks keep their rows; only the starter
-- tasks that still have no category are sorted into groups (renamed or edited
-- tasks are left as they are).

alter table public.tasks
  add column if not exists category text not null default '' check (char_length(category) <= 30);

update public.tasks t
   set category = v.category
  from (values
    ('Team photo with every bike in the crew', 'Team'),
    ('Fix a flat tire by the side of the road', 'Repairs'),
    ('Ride 20 miles together in one day', 'Riding'),
    ('Get a stranger to sign your zine page', 'Community'),
    ('Visit a local bike shop and learn one repair trick', 'Repairs'),
    ('Ride a hill nobody wanted to climb', 'Riding'),
    ('Make a team patch or sticker and wear it', 'Team'),
    ('Night ride with lights on every bike', 'Riding'),
    ('Pick up trash along your route', 'Community'),
    ('Play a punk song on speaker at a rest stop', 'Team')
  ) as v (title, category)
 where t.title = v.title and t.category = '';
