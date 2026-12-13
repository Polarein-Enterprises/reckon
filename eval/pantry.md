> **Synthetic evaluation document.** Written for the Reckon PRD-parser evaluation set. "Shelf" is a fictional app and the survey numbers are invented.

# Pantry app – v1 notes

Working name: Shelf. iOS + Android, one React Native codebase. Dates not fixed yet, we're aiming for "before summer".

Why: people throw away food because they forget what's already in the cupboard. In our survey (n=212) 61% said they had bought something in the last month that they already had at home.

Who: households of 2–5 people sharing one kitchen. Usually one person does most of the shopping but everyone takes things out.

From the interviews (14 households): nobody wanted to type things in. If adding an item takes more than a few seconds people give up after the first week. The two features people asked for without prompting were "tell me before the milk goes off" and "a shopping list that the rest of the family can see".

## What v1 needs to do

**Adding stuff**

- scan a barcode with the camera to add an item, look up name + picture from Open Food Facts
- if the barcode isn't found, let the user type a name and take a photo instead
- quantity + unit (e.g. 2 cans, 500 g), default quantity is 1
- expiry date: user picks it from a date wheel. maybe we can read the date off the package with OCR? probably v2
- quick-add for common things without barcodes (eggs, bananas, bread etc.)

**Seeing what you have**

- list of items grouped by location (fridge / freezer / cupboard), users can add their own locations
- sort by expiry date, soonest first
- search by name
- anything expiring in the next 3 days is highlighted at the top

**Using stuff up**

- swipe an item to mark it used up or thrown away (we want to know which, for the waste stats)
- partial use, like "used 200 g of 500 g"

**Reminders**

- push notification the morning before something expires
- users can turn reminders off or change the time they arrive
- weekly summary? not sure anyone wants this

**Shopping list**

- "buy again" button on an item adds it to the list
- items that reach zero go on the list automatically (a setting, on by default)
- tick things off while shopping, ticked items go into the pantry with today's date
- the list is shared with the household (see below)

**Household sharing**

- invite people with a link
- everyone in the household sees the same pantry and list, changes show up on other phones in under 5 seconds
- what happens if two people edit the same item while offline? last write wins is probably fine?

## Offline

- the app must work fully offline, people shop in places with bad signal. sync when back online
- barcode lookups obviously need the network – queue them and fill in the details later

## Accounts

- sign in with Apple, Google, or an email magic link. no passwords
- delete account and all data from settings (the App Store requires this)

## Performance

Cold start should be under 2 seconds on a three-year-old mid-range Android phone. The scanner has to recognise a barcode in under a second in normal kitchen light, otherwise people fall back to typing.

## Not in v1

- recipes / meal planning
- price tracking
- Apple Watch app, home screen widgets
- web version

## Analytics

- track: items added, items used vs thrown away, reminder opens
- no third-party ad SDKs, ever
- privacy policy needs updating – who owns that?

## Design

- dark mode
- support large text (Dynamic Type on iOS, font scale on Android)
- onboarding is 3 screens max and can be skipped

## Launch

- App Store and Play Store listings with screenshots
- beta through TestFlight and Play internal testing with about 30 households from the survey
- crash reporting (Sentry or similar)

## Success

How we'll know it works: 30% of households still add items in week 4, and households that use reminders report throwing away less food after a month.

## Open stuff

- monetisation: free with a household size limit? subscription? TBD
- do we support more than one household per user (e.g. a holiday home)?
