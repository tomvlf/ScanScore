# A calm start screen

- The play page without a game shows three rows: players, quiz and big screen, with
  Start below. A row that is ready gets a green icon. The first quiz is chosen in
  advance; a quick game is one choice away.
- Three tabs instead of five: Spelen, Spelers, Quizzen. Scores, the big screen,
  settings and signing out are behind the room name.
- One dialog connects a big screen, on this device or on another one. It closes as
  soon as the screen arrives.
- Hosts see whether a big screen is connected, also during a game. The server sends
  `{type:'screens', connected}` to the hosts of a room when one signs in and when a
  big screen comes or goes. A screen that loses power is noticed by the heartbeat.
- The same words everywhere: groot scherm, stand, speler, quizmaster.
- Only buttons keep a shadow. Labels above titles, tips, repeated hints, the theme
  swatches and "QR gekoppeld" on every player are gone.
- Choosing a game under Scores shows it at once, without an extra button.
- Signing out by an expired session closes an open menu, so the sign-in form is
  never covered.
