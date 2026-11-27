# Baby Face-Off

A party quiz about your own kids: **which baby grew up into who?** It runs on your own computer. The questions show on the TV, and the guests play on their phones by scanning a QR code. No accounts, no app, no cloud: your photos never leave your computer.

![A question on the big screen](docs/question.png)

| The answer, then and now | On the phones | The podium |
| --- | --- | --- |
| ![Then and now](docs/reveal.png) | ![A phone during a question](docs/phone.png) | ![The podium](docs/podium.png) |

## What you get

- **Questions made from your photos.** Upload baby photos, say who is in each, choose how many questions you want, and click one button.
- **Seven kinds of rounds**, mixed so the same kind and the same photo never come twice in a row:
  - *Who is this baby?*
  - *Blurry baby*: the photo starts out of focus and sharpens as the clock runs
  - *Which baby is …?*: pick the right photo
  - *Odd one out*: photos of one kid, plus one of another
  - *Same baby, or two different?*
  - *Who are these two?*: for a photo with two of the kids
  - *Who's that friend?*: for a photo of someone else's baby
- **Then → Now.** Tag a photo as an "after" picture and it is shown next to the baby photo when the answer is revealed.
- **A game-show feel.** Speed points, streaks, a fastest-finger bonus, two jokers per player (50/50 and Double down), live scores at the side, a full scoreboard every few questions, and a podium with awards.
- **An announcer** that reads the questions and answers aloud, with sound effects made in the browser.
- **Danish and English**, switched with one click, on every screen at once.
- **Your own questions** too, with or without a photo.

Up to 6 kids, 100 players, and 4 answers per question.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```sh
npm install
npm start
```

On a Mac you can double-click `start.command` instead; it also keeps the computer awake.

- **Setup:** http://localhost:3000/host
- **Big screen:** http://localhost:3000/screen (put this on the TV; `F` for fullscreen)
- **Guests:** scan the QR code on the big screen. They must be on the same Wi-Fi as the computer.

When your computer asks whether `node` may accept incoming connections, say yes, or phones cannot join. A VPN on the computer can also keep phones out. The setup and big-screen pages only open on the computer itself; guests can only play.

## Set up a quiz

![The setup page](docs/setup.png)

1. **Name the game.**
2. **Upload the photos**: all of them in one go. A photo uploaded twice is stored once.
3. **Say who is who.** Name the kids. Under each photo, tap the kid. Tap two kids if both are in it, **A friend** for someone else's baby (give the friend a name and a few wrong answers to get a *Who's that friend?* question), or **After** for a picture of the kid as they look now.
4. **Make the questions.** Choose how many, tick the rounds you want, and click **Make questions from photos**. Every kind of round is included and the photos are spread evenly over the kids; not every photo is used. Reorder, delete, change the time or mark a question as worth double. Add your own questions.
5. **Game rules.** Seconds per question, how often the full scoreboard comes up, jokers and streaks on or off, and whether phones show the photos or only the answer buttons.

Then open the big screen and play a test round with your own phone.

## Playing

On the big screen: `Space` / `Enter` / `→` next step · `F` fullscreen · `M` sound · `V` announcer · click a name in the lobby to remove it.

Phones that lose the connection rejoin with the same score. Guests who arrive late can join in the middle of a game.

| Points | |
| --- | --- |
| Right answer | 1,000 if instant, down to 250 as the time runs out |
| Streak | +50 per right answer in a row, up to +200 |
| Fastest finger | +50 for the quickest right answer |
| 2× question | doubles the speed points |
| Double down (joker) | doubles your speed points, or costs 300 if you are wrong |
| 50/50 (joker) | removes wrong answers |

The values live in `public/rules.js`.

## The announcer

`🎙` on the big screen, or `V`, turns the announcer on and off.

- **Built-in voice (default).** A voice that comes with the computer. It needs one in the game's language (on a Mac: System Settings › Accessibility › Spoken Content) and sounds like a computer.
- **A natural voice with ElevenLabs (optional).** In step 6 of Setup, paste an [ElevenLabs](https://elevenlabs.io) API key, choose a voice and click **Make the announcer voice**. The game works out every sentence the announcer may need for your kids' names, has ElevenLabs read each one once, and saves the recordings in `data/voice/`. After that the game plays them without the internet. Questions that repeat are recorded in several wordings, so it does not sound the same every time. Click the button again after you change names.

This is the only part of the game that contacts another computer, and only when you click the button. The sentences contain the names you typed. The key is saved in `data/voice.json` and is never shown again.

A recorded voice cannot know your guests' names, so it says "And the winner is…" and the screen shows who.

## Your data

Everything you add is in the `data/` folder: `config.json` (names and questions), `uploads/` (photos) and `voice/` (announcer recordings). Git ignores that folder. **Keep it that way if you publish your copy**: it holds your family photos.

Scores live in memory while a game runs. Keep the computer awake and the server running until the podium.

## Languages

The game is in Danish by default. The **Dansk | English** switch at the top of Setup changes every open page: setup, big screen and phones.

All texts are in `public/i18n.js`. To add a language, copy the `en` block, translate it, add the spoken variations in `SPOKEN`, and add the language to `LANGS`. A test checks that every language has the same texts.

## Options

| Environment variable | What it does |
| --- | --- |
| `PORT=4000` | Use another port than 3000 |
| `PUBLIC_URL=http://192.168.1.20:3000` | The address in the QR code, if the automatic one is wrong |
| `DATA_DIR=/some/folder` | Keep the quiz somewhere else than `data/` |

If the QR code shows the wrong address (several networks, a VPN), you can also pick the right one under Game rules in Setup.

## How it is built

Plain Node.js and plain JavaScript in the browser: no framework and no build step. Two dependencies, [`ws`](https://github.com/websockets/ws) for the live connection and [`qrcode`](https://github.com/soldair/node-qrcode) for the QR code.

| File | What it is |
| --- | --- |
| `server.js` | Web server, WebSockets, saving the quiz, uploads |
| `game.js` | The game itself: turning the quiz into questions, rounds, scoring, awards. No I/O. |
| `voice.js` | The optional ElevenLabs announcer |
| `public/setup.*` | The setup page |
| `public/screen.*` | The big screen |
| `public/player.*` | The phones |
| `public/i18n.js`, `public/rules.js` | Texts and point values, shared by server and pages |

## Tests

```sh
npm test
```

The engine and the server are tested directly. The pages are tested by playing whole games in a real browser, the big screen plus four phones, in both languages. Those tests use the dev dependency `playwright-core` and its Chromium (`npx playwright-core install chromium`) and are skipped without it. ElevenLabs is tested against a stand-in server, so no key or credits are needed.

`SHOTS=/some/folder npm test` saves a screenshot of every step of a game.

## Licence

[MIT](LICENSE)
