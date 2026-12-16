# Solstice Cat: web app setup

An invite-only team tracker: teams join with a code, complete tasks from the Bible, upload photo or video proof, and climb the leaderboard. It installs on a phone's home screen like an app.

You need two free accounts: **Supabase** (database, logins, file storage) and **Netlify** (hosting). Plan on about 20 minutes. Nothing here needs a terminal.

## 1. Create the Supabase project

1. Sign in at supabase.com and choose **New project**. Pick any name and region, and set a database password (save it somewhere; this app never asks for it).
2. When the project is ready, open **Project Settings, then API**. Copy two things:
   - **Project URL** (looks like `https://abcdxyz.supabase.co`)
   - **Publishable key** (starts with `sb_publishable_`; older projects call it the anon / public key)
   
   Do **not** copy the secret key or the `service_role` key anywhere. They bypass every rule in this app. The publishable key is safe to publish; the rules in `setup.sql` are what protect your data.

## 2. Turn on anonymous sign-ins

Open **Authentication, then Sign In / Providers**, switch **Anonymous sign-ins** on, and save. Each phone gets a quiet, invisible account; the team code is what lets it in.

## 3. Load the database rules

Open **SQL Editor, then New query**, paste the whole of `supabase/setup.sql`, and press **Run**. It is safe to run again later: it never deletes your teams, uploads or tasks, and the starter tasks are only added when the Bible is empty. It creates the tables, the locks, the table permissions that newer Supabase projects require, the `proofs` storage bucket, and ten placeholder tasks you can delete in HQ. A copy lives in `supabase/migrations/` for use with the Supabase CLI.

**Already set up before task categories existed?** Run `supabase/migrations/20261214205142_task_categories.sql` the same way, **before** uploading the new version of the app. It adds the category column and sorts the ten starter tasks into groups; nothing is deleted. (If the page goes up first, it still works, just without categories until you run this file.)

**Already set up with the old 1,000-point limit?** A task can now be worth 1 to 25,000 points. Run `supabase/migrations/20261214230602_points_up_to_25000.sql` the same way. It only raises the limit; no task is changed. Until you do, the database refuses scores above 1,000.

## 4. Point the app at your project

Open `config.js` in any text editor and replace the two placeholder values with your Project URL and publishable key. Save it. (The copy in this folder already holds the values for the project it was set up with.)

## 5. Put it online

Easiest: go to app.netlify.com/drop and drag the whole `solstice-cat` folder onto the page. Netlify gives you a web address right away, and you can rename it under **Site settings**. Cloudflare Pages and GitHub Pages work the same way. The site must be served over `https` for installing and for the service worker.

## 6. First login

1. Open your new address, tap **Organizer HQ** (or the **HQ** tab if you are already on a team), and sign in with the starting password **CIA2026**.
2. Go to **Password** and change it immediately. Until you do, anyone who knows the default can open HQ.
3. In **Teams**, tap **Mint a code** for each team and send each team its code. A team picks its name the first time it uses its code.
4. In **Bible**, delete the placeholder tasks and add your real ones. Type a **Category** (for example Riding, Repairs, Team) when you add a task, or tap **Category** on an existing task to change it. Teams see their tasks grouped under those headings, with how many are done in each. Tasks with no category sit under **Other**.

To install: on iPhone, open the address in Safari, tap Share, then **Add to Home Screen**. On Android, open it in Chrome and tap the menu, then **Install app**.

## How it is locked down

- Team codes and the HQ password never reach the browser. They are checked inside the database, and the HQ password is stored hashed.
- Wrong guesses are limited: 10 failed team codes and 8 failed HQ passwords per 15 minutes per phone.
- HQ always asks for the password. Nobody stays signed in: HQ signs out when you leave the HQ tab, switch to another app, close the page or reload it, and the sign-in is cleared in the database too. Every visit means typing the password again. It is one shared HQ password, not a login per person, so only give it to organizers.
- A team can only read and write its own folder in storage. HQ (once signed in) can remove any upload.
- Timestamps are set by the server, so a team cannot backdate a post.
- Deleting a team removes its code, its members, its rows and its uploaded files.

## Things worth knowing

- **Upload size.** The free Supabase plan allows 50 MB per file, and the app refuses bigger files with a clear message. On a paid plan you can raise the global limit in Storage settings, then raise `file_size_limit` for the `proofs` bucket in `setup.sql` and `MAX_VIDEO_BYTES` in `app.js`. Photos are shrunk to about 1280 px on the phone before they upload.
- **Big videos on weak signal.** Uploads are one-shot, so a long clip on a poor connection may fail and need a retry. Short clips are fine.
- **iPhone videos.** iPhones record HEVC. Phones and Safari play them; some desktop browsers will not. Leave the iPhone's **Settings, Camera, Formats** on **High Efficiency**: **Most Compatible** makes clips roughly twice as big, and a 30-second 1080p clip can then pass the 50 MB limit. As a rule of thumb, 30 seconds at 1080p is about 30 MB on High Efficiency, and 4K is about 85 MB or more.
- **Anonymous accounts.** Supabase does not clear them out automatically, and by default allows 30 new anonymous sign-ins per hour per internet address. A whole team on one venue Wi-Fi can hit that. If you expect a crowd, raise the limit under Authentication, Rate Limits. For a public launch, also turn on CAPTCHA (Authentication, Bot and Abuse Protection).
- **Fresh start.** The earlier Claude version stored its data inside Claude. Nothing carries over; mint new codes.
- **Changing the HQ password** signs every other device out of HQ straight away, and the old password stops working. The phone you changed it on signs out when you leave HQ, like any other time.

## What is in the folder

| File | What it does |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The app itself. No build step. The solstice colours live at the top of `styles.css`. |
| `config.js` | Your Supabase address and public key. |
| `manifest.webmanifest`, `sw.js`, `icons/` | Make it installable on a phone. `icons/logo.png` is the round badge in the page header. |
| `fonts/` | The Honk (headings) and Bodoni Moda (everything else) typefaces, with their SIL Open Font Licences, so the app loads nothing from Google Fonts. Honk is a colour font; it is a small fixed copy of the original, which has two adjustable axes. |
| `supabase/setup.sql` | The full database setup as it stands today: tables, security rules, storage bucket, starter tasks. |
| `supabase/migrations/` | Dated history of what was applied to the project, including the task categories update. |

## Sources

- Supabase storage file limits: https://supabase.com/docs/guides/storage/uploads/file-limits
- Supabase anonymous sign-ins: https://supabase.com/docs/guides/auth/auth-anonymous
