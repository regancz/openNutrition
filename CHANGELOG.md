# Changelog

Newest first. Each release is a `## vX.Y.Z (YYYY-MM-DD)` section, and the release notes on GitHub are
that section. Written for the people using the app: what changed for them, short.

## Unreleased

**New**
- Connect your Garmin account (Settings, Garmin) and see what it recorded on Today: last night's sleep and HRV, Body Battery, resting heart rate, steps, active energy and the day's activities, plus your scale's body fat beside the tape measurements. openNutrition only reads from Garmin, your Garmin food log is never imported, and none of it changes your targets. It syncs by itself in the background, and your Garmin password never reaches the server.

## v0.3.3 (2026-12-13)

Mostly fixes from your reports, better starting targets after a long review from a lifter in Discord, and a few of your ideas. Thank you!

**New**
- A short app tour, offered once after the setup: 12 stops on the real screens, from the rings to Look & Today. Plus three tutorials (log your first meal, make a recipe, set up supplements), all again from Settings, Tutorials. Nothing is logged by the tour itself, and nothing leaves your phone.
- Swipeable things show it once: the first diary entry, food or supplement row slides a little and springs back, and the overview nudges sideways. Not with reduced motion.
- Plans changed? Tap the training or rest chip on Today to swap that one day; tap again and it follows the schedule. Works with fixed days and with openGym. (#91, idea and first version by @viswavishu, thanks!)
- Add food shows what is left of the day (kcal, protein, carbs, fat) under the meal and date, so you no longer scroll back to the rings while logging. (Discord, thanks drakwen!)
- Today's overview is yours: put up to 4 more tiles next to the rings (fibre, water, fat, sugars, sodium...), choose which nutrients open under More nutrients and in what order, and switch off the protein-meal dots (Settings, Look & Today, Today screen). Nothing changes until you do. (#100, thanks @Gitoffomalawn, and drakwen on Discord)
- Today is shorter: your goals sit next to the rings instead of under them, so the meals come up a third sooner. Prefer the big numbers? Settings, Look & Today, Today screen, Compact overview off. The supplements on Today fold to one line ("2 of 4") with a tap on their title, and stay folded. (Discord, thanks drakwen!)
- Duplicate a recipe, from the recipe or from the Recipes list. (#86, thanks @Borgna02)
- Supplement history rows have a one-tap repeat. (#88, thanks @Alex-Keyes)
- Personal tokens can read what you pick: daily totals, the coach view (foods, notes, measurements, check-ins), or both. The summary API now has fibre per day and the fibre target. (Discord, thanks shaee5528!)

**Changed**
- Starting targets: the pace is a share of your body weight now (losing 0.25, 0.5 or 0.75 % a week, gaining 0.1, 0.15 or 0.25 %), so it fits a 50 kg and a 120 kg person alike and slows down as your weight changes. The activity factors are lower (they put lean people well over what they burn), fat starts at 0.8 g per kg and protein at 2 g per kg when gaining. The weekly check-in still corrects all of it from what you really eat and weigh. (Discord, thanks drakwen!)
- Stats opens with what steers a diet: your weight with its trend, then how much you eat on average. Logged days, streak and the heatmap moved down. If you sorted Stats yourself, your order stays. (Discord, thanks drakwen!)
- The supplement picks in the setup have fish oil and vitamin B6, most useful first. (Discord, thanks drakwen!)
- Protein meals on Today no longer claim that spreading protein builds more; the dots just show how it's spread. (Discord, thanks drakwen!)

**Faster**
- The app downloads about half the JavaScript on start: each language is its own small file now, fetched when you use it, instead of all nine at once. Biggest difference on older phones. (Discord, thanks drakwen for "feels slow"!)
- Today asks the server for less: the same data is fetched once even when two cards want it, and the days before and after load once the day on screen is there.

**Fixed**
- Editing or deleting your own product from a direct link no longer leaves the app afterwards; it goes to Foods.
- Self-hosted with Docker Compose: the `.env.example` said `AUTO_MIGRATE=false`, which overrides the image, so servers set up from it never migrated on start and 0.3.2 broke the diary ("column saved_meal_id does not exist"). It now says `true`, and a server whose database is behind says so in its log with the fix. **Already set up? Change `AUTO_MIGRATE=false` to `true` in your `.env` (or run `docker compose --profile tools run --rm tools npm run db:migrate`) and restart.** (Discord, thanks andi242, seals187 and zkssyth!)
- Targets you set from a past date now cover every day up to today, also the days that had later targets. The editor says how many it replaces. (#94, thanks @OrlandoHVProg)
- Training-day targets that follow openGym switched off, because openGym leaves free days out of its plan and every listed day looked like training. Free days count as rest now. (#90, found and explained by @viswavishu, thanks!)
- Open Food Facts import: a product with one value per 100 g and the rest per serving keeps its energy and macros, a re-import without energy no longer wipes the numbers a product had, and a stray NUL character in the dump no longer stops the import. (#89, #83, thanks @OrlandoHVProg)
- A nutrition label photo with values per serving and no weight for the serving (US labels in cups) fills the form and asks for the serving size, instead of "No nutrition table found". (Discord, thanks redoctober31983!)
- iPhone: if the app ever ends up zoomed in, it goes back as soon as the keyboard closes or you return to the app. Today's header keeps its buttons on screen at the largest text size. (TestFlight)
- Android: the Settings title and the meal and date pills on the add page are no longer cut by the status bar fill. (#79 and #106, thanks @KuanKan410 and @bridenspence-wq)
- Android: on phones whose WebView reports no status bar, Today's title no longer sits under the clock. (Discord, thanks drakwen!)
- Your own server: `docker stop` stops it at once and cleanly (the database is closed first) with exit code 0, instead of waiting 10 seconds and killing it. (Discord, thanks giannello!)
- Chinese search finds names with rare Han characters too. (#78, thanks @KuanKan410)

## v0.3.2 (2026-12-08)

Your ideas from Discord, GitHub, TestFlight and email, a handful of iPhone fixes, and Chinese, both Simplified and Traditional. Thank you!

**New**
- A meal plan you tick off: put your saved meals on set weekdays (a meal's ··· menu on Today, or Settings, Meals, Meal plan). On those days each one waits in its meal on Today, and one tap on its circle logs it. (An idea sent by email, thank you!)
- Recent has a second order, Most often: the foods you log most in the last 90 days with how many times, and in a meal that meal's favourites. (#61, idea and first version by @Borgna02, thanks!)
- Open Food Facts can search in your country: pick it in Settings, General, and searches offer "Search in Italy" next to "Search everywhere". (#59, idea and first version by @Borgna02, thanks!)
- Make a recipe from a meal: in a meal's ··· menu, its foods become the recipe's ingredients, and one portion of the recipe can take their place in the diary. (#53, idea and first version by @Borgna02, thanks!)
- Stats is yours to arrange: hide the cards you never look at and put the rest in your order (Settings, Look & Today, Stats screen). (#47, thanks @seals187)
- Setup asks in your units: a cm · kg / ft · lb switch right where you type height and weight, with height in feet and inches. Browsers set to the US start in feet and pounds. (An idea sent by email, thank you!)
- Copy your day as text, at the bottom of Today, to ask any AI chat what it thinks.
- Describe your meal reads an answer pasted from any AI chat (lines, JSON or CSV) and logs it. "Copy a prompt" gives the chat the format.
- Number fields select their value when you tap them, so you just type the new one. (#54, thanks @Borgna02)
- Imports make foods of their own from rows with a weight, so they turn up in search and "Eat again" works. (#52, thanks @Borgna02)
- Simplified Chinese, with Chinese food search. (#50, thanks @KuanKan410)
- Traditional Chinese, on the same Chinese search, with Taiwanese food names and amounts. (#49, thanks @kcwang-tw)
- Server admins can import the Taiwan Food Nutrient Database (`npm run import:tfda`). (#48, thanks @kcwang-tw)
- A food with gaps (a scan without carbs, say) can be copied and filled in as your own: "Gaps? Copy it and fill them in" under its numbers. Your copy keeps the barcode, so the next scan finds it. (TestFlight, thank you!)

**Fixed**
- The swipe back from the left edge works in the iPhone app. (#44, thanks @loewe312)
- The goal screen shows your own ring colours. (#45, thanks @loewe312)
- iPhone: tapping a text field no longer zooms the whole app in and leaves it there, cut off on the right. (#65, thanks @hariharan-ingersal, and TestFlight)
- iPhone: the strip under the clock above the search bars is filled, so the list no longer scrolls by behind it. (TestFlight)
- Linking openGym from its web page works when openGym runs on its own subdomain, without setting OPENGYM_URL. (#70, thanks @ke5jzm)
- USDA survey foods offer real portions ("1 large") instead of codes like "60710". Server admins: rerun `npm run import:usda` to fix the stored ones.
- Describe your meal and meal photos pick a food you saved yourself before a catalogue entry with a similar name, also when yours is named in your own language. (#69, thanks @2104k0)
- The camera icon and "Start camera" sit properly centred on the Scan barcode screen. (#72, thanks @Alex-Keyes)
- Chinese search finds rarer characters too. (#73, thanks @KuanKan410)

**Your own server**
- Import a food table of your own from CSV (`npm run import:csv`, see docs/data-sources.md): regional foods, a national table, with its licence shown on the about page. (#64, idea and first version by @crackedpotato007, thanks!)
- Migrations 0019 and 0021 (Chinese search keys) and 0020 (diary entries remember their saved meal) run on start with AUTO_MIGRATE.

## v0.3.1 (2026-12-06)

The first update of the public beta: what you reported in the first two days, and the first pull requests from the community. Thank you!

**Get it**
- Android: the APK on this release and on opennutrition.ch, or the Google Play beta.
- iPhone: the TestFlight beta.
- Your own server: `docker compose pull && docker compose up -d` (compose now uses the GHCR images).

**Fixed**
- Saving works over plain http on a home network address (it failed with "Something went wrong").
- An IP address in APP_URL no longer breaks the openGym link and the progress page.
- A database password with # @ / ? % works.
- Imports no longer count a day twice because of a "Total" row.
- Text size applies at once on the iPhone, and the iPhone no longer zooms in on small text fields.
- Label photos keep sugars and saturated fat.
- The Open Food Facts bulk import reads the current export again; impossible values get a warning.
- Fibre, sugars and starch sit under carbs, the fats and omega-3s under fat.
- Drinks follow Imperial: fl oz everywhere, reminders included.
- Eggs, bananas or a slice start at one piece instead of 100 g.
- The weight field keeps its focus in the setup.
- Vitamins no food states show "–" instead of "0 µg".

**New**
- Sign in on another device with a one-time code (Settings, Account): handy for the phone apps.
- Edit and delete your own products and supplements.
- Add a product with the values per serving, as printed on the label.
- Recipe ingredients by barcode, scanned or typed.
- Your own protein, carbs and fat split in %, and a measured resting energy instead of the formula.
- Bold ring colours and your own colour.
- The Navy body fat estimate says what it still needs.
- Imports from FatSecret (Detailed report, any language) and Lifesum.
- Vietnamese.
- Photo analysis: a bowl of rice is matched as cooked rice, not dry rice.
- Link openGym says when it needs a server, or when the server does not allow openGym's address yet.

**Thanks** to everyone who reported, and to @rafael-sant-ana, @tapanmeena, @kcwang-tw, @Borgna02, @videejay and @cbao97 for their pull requests.

## v0.3.0 (2026-11-30)

The first release on GitHub, and the version the public beta starts with on 5 December.

**Get it**
- Android: the APK on this release and on opennutrition.ch, or the Google Play beta.
- iPhone: the TestFlight beta.
- Your own server: Docker images on GitHub Packages, `ghcr.io/duartesantos8/opennutrition` and
  `ghcr.io/duartesantos8/opennutrition-tools`, for amd64 and arm64.

**New in the apps**
- Use on this phone only, now on the iPhone too (from TestFlight build 4): no server, no account, the foods built in.
- The barcode scanner reads codes on the phone itself. Google's ML Kit is gone, so nothing about a
  scan goes to Google.
- Health Connect on Android, like Apple Health on the iPhone: what each logged day adds up to is
  written there when you switch it on (energy, nutrients and water). Nothing is read back.
- Android APK updates download by themselves and install with one tap; one download at a time, only
  complete files, cleaned up afterwards.
- The app shows which server it uses, checks it live, and lets you change it before signing in.
- A start animation: the kiwi builds itself while the app starts.
- A Google Play build without the updater and exact alarms.

**On the server**
- Settings shows the server's real version instead of 0.1.0.
- The demo script can sign up on an invite-only server.

**Project**
- New README and documentation: self-hosting, configuration, phone apps, how targets are worked out,
  FAQ, contributing, security, privacy, notices.
