# BROOM BROOM: one-way car sharing for Luxembourg City

Working prototype for Part 4 (Technology and Data) of our DTF5 hackathon project. It has two parts: the customer app, which runs in a phone layout, and the ops and City view.

**Live demo:** https://broom-broom.onrender.com (customer app) and https://broom-broom.onrender.com/ops (ops and City view). Nothing to install. The free hosting sleeps after 15 minutes without visitors, so the first visit after that takes about a minute.

## Run it on your computer

You need Python 3.9 or newer. Macs usually have it; on Windows, install it from python.org. Nothing else needs installing.

```
git clone https://github.com/hakimovhere/broom-broom-part4.git
cd broom-broom-part4
python3 server.py
```

(On Windows the command is `python server.py`.)

- Customer app: http://127.0.0.1:8000
- Ops and City view: http://127.0.0.1:8000/ops
- To use it on a phone on the same Wi-Fi, run `python3 server.py --lan` and open the address it prints.
- To use another port, add `--port 8100`. To skip the live City feed, add `--offline`.

On a computer, open the app in a narrow window or in the browser's phone view (in Chrome, press Cmd+Option+I then Cmd+Shift+M). On a phone it fills the screen.

**Everyone shares one demo.** The server keeps a single demo in memory: a trip booked by one person shows up for everyone, and restarting the server resets it. To start clean, open the menu, then **Demo controls**, then **Reset**.

## Demo script (2 minutes)

1. Open the app. The logo drives in.
2. Tap **I already have an account**, or go through sign-up to show the licence rule for non-EU licences.
3. Open the menu, then **Demo controls**, then **Reset to the worked example (17:40)**.
4. Tap **Where to?**, then **Glacis** (or type any address or postcode, such as `L-2449 12`).
5. Point at the choice: the Glacis car park gives no credit, but Rond Point Schuman in Limpertsberg is a 3-minute walk and gives **+€3**. Tap **How is this calculated?** to show R = (0.7 expected trips + 1 missed search) ÷ 1 = 1.7.
6. Pick Schuman, then tap **Book** and **Unlock**, then **Start navigation**. Directions are turn by turn, with voice.
7. Tap **I have parked**, then **End trip**. The receipt shows €4.86 and a €3 credit.
8. Keep **/ops** open next to the phone. It shows R per district, the fleet, the tasks, the box events, the trip with the car moving, and the two data feeds the City receives.

## Demo controls (menu, then Demo controls)

- **Clock:** follows real time ("Now"), or set it to 08:10, 12:30, 17:40 or 22:15.
- **No mobile signal:** unlocking and ending the trip still work, and the payment waits until signal is back.
- **Door left open:** the trip cannot end until it is closed.
- **Car-park data:** switch between live counts and the saved snapshot from 30 November 2026, 12:02.
- **Pricing:** switch between €0.20 a minute + €0.35 a km and a €9 flat fare.
- **Missed search:** add one in any district.
- **Reset:** go back to the worked example, or restart from sign-up.

URL shortcuts: `/#nosplash`, `/#nosplash&plan=glacis&spot=carpark-7`, `/#nosplash&screen=demo`.

## What is real and what is simulated

- **District map:** the 24 districts of Luxembourg City (Ville de Luxembourg, data.public.lu, CC BY 4.0).
- **Car-park free spaces:** live, updated every minute (Ville de Luxembourg, feed.vdl.lu, CC BY 4.0). Without internet, the app uses the saved snapshot.
- **Open-air parking:** the City's 155 open-air public parking sites (Ville de Luxembourg, maps.vdl.lu, CC BY 4.0). They are offered only where fewer than two car parks with live counts are within a 12-minute walk.
- **Addresses:** all 179,817 addresses in Luxembourg, searchable by street, number or postcode (BD-Adresses, Administration du cadastre et de la topographie, data.public.lu, CC0). Trips can end at any of the 21,225 addresses in Luxembourg City.
- **Directions:** routes on OpenStreetMap roads (© OpenStreetMap contributors, ODbL), from the public OSRM router (router.project-osrm.org). Only the demo car's start point and the car-park entrance are sent. A real service would run its own router.
- **Simulated:** cars, trips, demand history, users, the licence and selfie check, and payments.

## Host it (free)

`render.yaml` describes a free [Render](https://render.com) web service. Here's how to set it up:

1. Sign in to Render with GitHub.
2. Go to **New**, then **Blueprint**, and pick this repository.
3. Apply.

Render gives a link like `https://broom-broom.onrender.com`. Free services go to sleep after 15 minutes without visitors, so the first visit after that takes about a minute to load.

Fonts: Archivo (SIL Open Font License, in `static/fonts`).
