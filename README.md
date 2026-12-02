# Recipe Box

A private recipe website for you and the people you invite.

- **Save recipes** by pasting a link, pasting lots of links at once, uploading a spreadsheet, or typing them in.
- **Gluten-free and dairy-free swaps** show under each ingredient that needs one, like tamari for soy sauce or dairy-free butter for butter.
- **Meal plan** with a calendar for each week and a **shopping list** that combines ingredients and sorts them by aisle. You can text the list to yourself.
- **What can I make?** List what's in your kitchen and your recipes are ranked by how much of each you already have.
- **Cooking mode** keeps your screen on and walks you through one step at a time. On phones, **Ingredients** and **Steps** are two tabs; while cooking, Steps keeps your place, so you can check an amount and come right back to the same step.
- **Text a recipe** to anyone in your recipe box. The link is the recipe's own permanent address, so it only opens for people with a login; anyone not logged in logs in first and then lands on the recipe.
- **Your own logins.** You're the owner. Anyone who is logged in can add a friend as a "contributor" (can add recipes and edit their own) or a "viewer" (can browse, plan and cook). Only you see the full list of people, and only you can change someone's role, reset a password or remove them.

Everything is saved as plain files in a private GitHub repository that you own. Nothing uses Google, ads or tracking, and search engines are told to stay out.

**Cost: $0.** It runs on Cloudflare Pages' free plan and GitHub's free plan. A custom web address (like `ourrecipes.com`) is optional, about $10–15 a year.

---

## Setup (about 20 minutes, once)

You'll make two GitHub repositories: one for this code and one for your recipes. Keeping them separate means saving a recipe never rebuilds the website.

### 1. Put this code on GitHub

1. Sign in at [github.com](https://github.com) (or make a free account).
2. Click **+** (top right), then **New repository**. Name it `recipe-box`, choose **Private**, and click **Create repository**.
3. On the new repository's page, click **uploading an existing file**, drag in **everything inside this folder** (not the folder itself), and click **Commit changes**.

### 2. Make the recipe storage repository

1. Click **+**, then **New repository** again. Name it `recipe-box-data`, choose **Private**, and tick **Add a README file** (the repository must not be empty).
2. Click **Create repository**. You don't need to put anything in it. The site fills it as you add recipes.

### 3. Make a key that lets the site save recipes

1. Go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens** ([direct link](https://github.com/settings/personal-access-tokens/new)).
2. **Token name:** `recipe-box`. **Expiration:** pick the longest option (you'll need to make a new one when it expires).
3. **Repository access:** choose **Only select repositories** and pick **`recipe-box-data` only**.
4. **Permissions → Repository permissions → Contents:** set to **Read and write**.
5. Click **Generate token** and copy it (it starts with `github_pat_`). You won't see it again, so keep it handy for step 4.

This key can only touch your recipe storage repository, nothing else on your account.

### 4. Put the site on Cloudflare

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com) (or make a free account).
2. Go to **Workers & Pages**, then **Create application → Pages → Connect to Git**. (Make sure you're on the **Pages** tab, not Workers.) Connect your GitHub account and pick the **`recipe-box`** repository.
3. Build settings:
   - **Framework preset:** None
   - **Build command:** leave empty
   - **Build output directory:** `public`
4. Open **Environment variables (advanced)** and add these. Click **Encrypt** on the two marked secret.

| Name | Value |
|---|---|
| `GITHUB_TOKEN` (secret) | the token from step 3 |
| `GITHUB_REPO` | `your-github-username/recipe-box-data` |
| `SESSION_SECRET` (secret) | any long random text, at least 32 characters. Mash the keyboard. |
| `OWNER_USERNAME` | the username you'll log in with, like `jess` |
| `OWNER_NAME` | your name as it shows on the site |
| `OWNER_PASSWORD` (secret) | your password |

5. Click **Save and Deploy**. After a minute you'll get an address like `recipe-box-abc.pages.dev`.

If you forget a variable, add it under your project's **Settings → Variables and Secrets**, then go to **Deployments** and click **Retry deployment** on the latest one.

### 5. Log in and invite people

1. Open your site address and log in with your owner username and password.
2. Go to **People** and add your friends. Give each a username, a password and a role. Send them the site address with their login. They can add people too: their **People** page only shows the add form, and the list shows you who added whom.
3. On your phone, open the site and choose **Add to Home Screen** so it opens like an app.

---

## Everyday use

The home page is a search box and a short menu: **Add a recipe**, **Browse recipes**, **Build my day**, **Plan my week**, **Shopping list** and **What can I make?** Below that are today's meals, **My favorites**, **Everyone's favorites / New this week**, and the recipes you opened lately. Recipes only show up once you search or tap **Browse recipes**.

| To... | Do this |
|---|---|
| Take the tour | The first time someone opens the home page, it asks "Want a quick tour?" The tour points out search, the shortcuts, favorites, the menu, then opens a recipe and shows Start cooking, the heart, the **⋯** button, servings and grams, timers and nutrition. Take it again anytime: **Settings → Take the tour**. People who skip it get a one-time tip pointing at **⋯** the first time they open a recipe. |
| Find something easy or kid-friendly | **Browse recipes → Show**: Easy (30 minutes or less, 10 ingredients or fewer), Kid-friendly, or both. Kid-friendly is a best guess: no hot peppers, alcohol or strong flavors. Add the tag "Kid-friendly" to a recipe to always include it, or "Not for kids" to leave it out. |
| Find a recipe | Type in the search box on the home page. Recipes with your words in the name come first. For diet, meal and cuisine filters, tap **Filter** under the results or **Browse recipes**. |
| Keep a favorite | Open a recipe and tap the **heart** (tap again to take it out). Everyone has their own favorites, and they follow you to any device. |
| Sort favorites into collections | On a favorite, tap **⋯** then **Add to a collection** (or **Change collections**) and tick or start one, like "Thanksgiving" or "Quick lunches". Rename or delete them under **My favorites → Edit collections**. |
| Mark that you cooked something | Tap **⋯** then **Made it today**, or tap **Made it** when you finish cooking mode. Everyone sees "Made 3 times · last on Nov 20 by Mom" in the ⋯ menu. To undo it the same day, tap **⋯ → Undo Made it today**. |
| See what everyone likes | **Everyone's favorites** on the home page shows the recipes the most people favorited. **New this week** shows what was added in the last 7 days. |
| Save a recipe from a website | **Add → From a link**, paste, check it over, **Save** |
| Save one from TikTok, Instagram or Facebook | **Add → From a link** and paste the post's link. If the caption links to the recipe on a website, the full recipe (with photo) comes from there; otherwise the caption is sorted into ingredients and steps. TikTok works reliably. Instagram and Facebook sometimes don't share the caption: then copy it and use **Paste text**. Posts that only say "link in bio" can't be followed: open their profile link and paste that page's link instead. |
| Save one from a text or an email (or any caption) | **Add → Paste text**. If the text links to a recipe website, you'll get a **Get it from…** button for the full version. Copy the caption or message, paste it, tap **Sort it into a recipe**, check the boxes, **Save**. You can paste the post's link too, so you can find the video again. |
| Save lots at once | **Add → Lots of links**, paste one per line |
| Import a spreadsheet | **Add → Spreadsheet**, download the template, fill it in, save as CSV, upload |
| See swaps | Under **Ingredients**, tap **Gluten-free** or **Dairy-free** next to "Show swaps" |
| Grams instead of cups | Tap **Grams** next to the Ingredients heading. Cups and pounds become grams (ml for liquids), spoons stay as they are, and oven temperatures switch to °C. The site remembers your choice. |
| Switch between ingredients and steps (phones) | Tap **Ingredients** or **Steps** under the recipe title. Each keeps its own spot and your ticks. While cooking, the Steps tab says which step you're on (like "on 4 of 9"), and Ingredients has a **Back to step 4** button. On a computer both show side by side. |
| Dark mode | **Settings → Preferences → Appearance**: **Auto** (matches your phone), **Light** or **Dark**. Saved on each phone or computer. Printing and PDFs always stay light. |
| Hear the steps | In cooking mode, tap **Read aloud**. Each step is read out when you get to it (Next, Back or tapping a step). Tap again to stop. It uses the phone's own voice, so nothing is sent anywhere, and it remembers your choice next time. |
| Time something | Tap any time in a step, like **⏱ 25 minutes**. The timer stays on screen while you move around the site, and beeps (and buzzes on Android) when it's done. Keep the screen on with cooking mode. |
| See nutrition and MyPlate | Tap the calories under the title, or open **Nutrition** at the bottom of the recipe (it shows calories, carbs, protein and fat until you open it). Pick your daily calories once and the site remembers it on that device. |
| Plan meals | **Meal plan**, tap **+ Add** on a day, or on a recipe tap **⋯ → Add to meal plan**. Use the arrows or the date box to change weeks. |
| Move a meal | Tap **Move** on the meal and pick the day (this week or next). |
| Reuse a week | **Meal plan → Menus**. Save this week as a menu ("Taco week"), or add a saved menu, or the week before, to any week. |
| Shop | The shopping list under the plan updates by itself. Tap **Text list** to send it to your phone. |
| Pick by meal on "What can I make?" | Use **Meal** (Breakfast, Dinner, Lunch, Snacks), **Show** (Easy, Kid-friendly) and **Diet** above the matches. |
| Use it with no signal | Open the site once with a connection. After that, your meal plan, shopping list and any recipe you've opened still open with no signal, and a strip at the top says you're offline. Checkmarks you make offline are kept on the phone and saved when the signal comes back. Adding or changing recipes needs a connection. |
| Put it on your home screen | Phones show a one-time card on the home page with the taps (and a real **Install** button on Android). It's also under **Settings → Home Screen** any time. |
| Text a recipe | Open it, tap **⋯**, then **Text it** (on a computer: **Share**, then **Copy link** or **Email it**) |
| Save a PDF | **⋯ → Save as PDF** on any recipe, then choose "Save as PDF" in the print window. You get one styled page: title, quick facts (time, serves, oven, calories), what you need and the steps, shrunk to fit. It follows your servings and Cups/Grams choice. |
| Delete a recipe | **⋯ → Edit recipe**, then **Delete recipe** at the bottom |
| Add a friend | **Settings → Invite someone**. Text or email them the link; they pick their own username and password. Links work once, for 14 days. (Or **Set up a login for someone** to make it yourself.) |
| Your preferences | **Settings → Preferences**: Cups or Grams, daily calories, which swaps to show, Home Screen help, log out |
| Change your password | **Settings → Password**. The owner's password is `OWNER_PASSWORD` in Cloudflare: change it there and redeploy. |
| See everyone, change someone's role or password, or remove them | **Settings → See everyone** (owner only) |

Some sites block automatic imports or don't include recipe data. You'll see a message, and you can type those in instead.

## Keeping it out of Google and AI tools

Everything is behind a login, so search engines and AI crawlers can only ever reach the login page. On top of that, every page and file tells them to stay out (`robots.txt`, a "noindex" tag and header on everything, and a no-AI content signal).

Link previews are the one exception: when someone texts or posts a link, apps like iMessage, WhatsApp and Facebook may read the login and invite pages and the picture in `public/icons/og-image.png`, so the link shows the Recipe Box logo and a short description instead of a bare web address. They can't see any recipes.

Once ourrecipebox.app is connected, also turn on Cloudflare's blocker: in the dashboard pick the domain, go to **Security → Settings**, find **Block AI bots**, and choose **Block on all pages**. Under **AI Crawl Control** you can block the Search, Agent and Training groups too.

## Your domain: ourrecipebox.app

The site's address is **https://ourrecipebox.app**. Nothing in the code names the address: login links, invite links and link previews all use whatever address the page was opened on.

1. In Cloudflare, go to **Domain Registration → Register Domains**, search for `ourrecipebox.app` and buy it. Turn on auto-renew. Cloudflare charges the registry's price with no markup (about $14 a year for .app once the first year is up).
2. Go to **Workers & Pages → recipe-box → Custom domains → Set up a custom domain**, type `ourrecipebox.app` and continue. Cloudflare sets up the rest, including the secure lock. It can take a few minutes to start working.
3. Optional: add `www.ourrecipebox.app` the same way, so both work.
4. Your old `recipe-box-eal.pages.dev` address keeps working, so links you've already sent still open.

Browsers only open .app addresses over a secure (https) connection. Cloudflare handles that automatically, so there's nothing to set up; just don't be surprised if the address won't open in the first few minutes while the certificate is issued.

Do this **before** asking everyone to put the site on their Home Screen. Logins, the offline copy and Home Screen icons belong to one web address, so people need to log in again and re-add the icon on the new address.

## Loading the 1,935 starter recipes

The starter collection comes as 21 spreadsheets or one big file (`gf-df-recipes-all-1935.csv`). Every recipe is gluten-free and dairy-free.

- `batch01` to `batch15`: 1,500 everyday recipes (Mexican, Asian, Haitian, Caribbean, Latin, Spanish, Italian-American, American, sheet pans, soups, sides, sauces, breakfast, desserts).
- `batch16` to `batch18`: 300 low-carb recipes with no added sugar (most are keto).
- `batch19`: 75 non-alcoholic drinks (aguas frescas, Peruvian drinks, teas, coffees, lemonades), 29 of them sugar-free.
- `batch20` and `batch21`: 60 cold-press juices and wellness shots (20 fruit, 20 fruit and veggie, 20 veggie). Nutrition for juices allows for the pulp you throw away.

1. Log in as the owner and go to **Add → Spreadsheet**.
2. Choose a file. The site shows every row, then **Save**. It saves 25 recipes at a time, and each group of 25 is one commit in your GitHub data repo. The Keto, Diabetic-friendly and No added sugar labels are worked out in your browser as they save.
3. Repeat for the next file. Order doesn't matter: links like "Make first: Salsa Verde" are found when you open a recipe.

Uploading all 1,935 makes about 78 commits, well under GitHub's limits.

## Nutrition and MyPlate

Every recipe shows an estimated nutrition table (calories, fat, saturated fat, cholesterol, sodium, carbs, fiber, sugars, protein) per serving, plus the classic MyPlate: how much of your day's vegetables, fruits, grains, protein and dairy one serving gives you, how much to have for a meal at your calorie level, and what to add to round out the plate.

All of it is worked out in your browser from tables built into the site, so it uses no server requests and nothing is looked up online:

- `public/shared/nutrition-data.js` holds about 180 everyday foods with values from USDA FoodData Central (SR Legacy). Every ingredient line is matched to one of them and converted to grams.
- `public/shared/nutrition.js` does the math and holds the MyPlate daily amounts (USDA, 2020 to 2025 Dietary Guidelines, calorie levels 1,200 to 3,200).
- `_routes.json` lets the browser load these files without going through the login check, so they never count toward Cloudflare's request limit. They hold only code and public USDA numbers. Your recipes still need a login.

The numbers are estimates. Brands, exact sizes and how much oil soaks in will change them. Each recipe says how many ingredients were counted. For dairy, only fortified soy milk or soy yogurt counts toward the MyPlate dairy group; almond and oat milk don't.

To add or fix a food, see `tools/nutrition/README.md`, or edit `nutrition-data.js` by hand (values are per 100 g).

### Build my day

**Meal plan → Build my day** picks breakfast, lunch, dinner and two snacks or drinks from your recipes so the whole day lands close to MyPlate at your calorie level. Each pick comes with a portion sized to that meal's share of the day. You can:

- **Swap** one pick for another good fit, or **Keep** a pick so **New day** works around it.
- Choose **Easy only** (30 minutes or less), a **Diet** (Keto, Diabetic-friendly and so on), and your daily calories.
- The starter recipes are dairy-free, so the dairy group usually comes up short. The tips suggest a glass of milk or yogurt, or fortified soy milk for anyone who's dairy-free. Use the **Diet** menu to plan for a specific diet.
- **Add to meal plan** puts all five on a day you pick, scaled for how many people are eating, and the shopping list updates.

It runs in your browser in a split second and costs no extra server requests. It uses a short nutrition summary that is saved with each recipe when you add or edit it, and it skips recipes without a servings number. Recipes saved before this feature have no summary until you open one and click **Save**. A fresh load of the starter spreadsheets gets them all.

## Good to know

- **Photos.** Recipes you add from a link save that page's preview photo link (its og:image). The picture itself is never downloaded or stored; it loads from the recipe site. Everything else gets cover art drawn by the site: the color shows the cuisine and the icon shows the kind of dish. It takes no storage. Paste a photo link in **Edit** anytime to use a real picture.

- **Updates reach everyone by themselves.** After you upload a new version, open apps (including Home Screen icons left running in the background) switch to it the next time they come back to the screen. If someone is in the middle of cooking, a timer or a form, they get an **Update** bar instead, so nothing is interrupted. When changing the code, put a new version in `public/version.json` and the same text after `app.css?v=` in `index.html`, `login.html` and `join.html` (the tests check they match).
- **Offline on iPhone** works best from the home screen icon. Safari clears saved website data for sites that aren't on the home screen if you don't visit for a while, so the offline copy may need a visit with signal first. Logging out clears the offline copy from that device.
- **Your recipes are yours.** Every recipe is a readable file in `recipe-box-data/recipes/`, with a full history of every change. Each person's meal plans are in `plans/`, their favorites and collections in `mine/`, their saved menus in `menus/` and their kitchen list in `pantry/`. Everyone's **Made it** marks are in `made.json`, the everyone's-favorites tally in `favcounts.json`, and invite links in `invites.json`. If you delete one by mistake, GitHub's history still has it.
- **If you edit files directly on GitHub,** go to **People → Rebuild recipe list** afterward so the site picks up the changes.
- **Swaps and gluten/dairy labels are matched by ingredient name.** They're helpful reminders, not a guarantee. Always check product labels for anyone with celiac disease or a milk allergy.
- **Free plan limits:** 100,000 server requests a day, far more than a site for friends uses. Cloudflare's free plan also allows only about 10 ms of computing per request. The site is built for that: the recipe list is stored in small files of 150 recipes (`index/0001.json`, `index/0002.json`, … plus `slugs.json`, which says which file each recipe is in), so a save only rewrites one small file. With all 1,935 starter recipes loaded, saving a batch of 25 takes about 4 ms and an edit about 3 ms.

## Trying it on your own computer (optional)

With [Node.js](https://nodejs.org) 20 or newer installed:

```
node tests/dev-server.mjs
```

Then open http://localhost:8788 and log in as `owner` / `owner-pass-123`. Recipes are kept in memory and vanish when you stop it.

Tests: `npm test` (server, GitHub storage and nutrition checks).

## What's where

```
public/            the website (pages, styles, app code)
  sw.js            the offline copy (fresh from the internet when there's a signal)
  version.json     which version is live, so open apps know to update
  join.html        where invited people pick their username and password
  icons/           home screen icons
  shared/          ingredient parsing, swaps, shopping lists, nutrition, pasted-text reader
functions/         server code Cloudflare runs
  _middleware.js   login check and privacy headers on every request
  api/[[path]].js  everything under /api/
  s/[token].js     sends old share links to the recipe's page
lib/               logins, GitHub storage, recipe scraper
tests/             automated tests and the local test server
```
