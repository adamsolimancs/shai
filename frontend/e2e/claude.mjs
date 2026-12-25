import { createServer } from 'node:http';

import { claudeStream } from '../test/assistant/claudeStream.mjs';
import { seasonOf, today } from './fixtures.mjs';

// Stands in for the Claude API. The site's own route, lookups and link filter are the real
// ones; only the words come from here. A scenario changes how it behaves:
//   { hold: 'lookup' }    asks for its lookups, then waits for the next scenario
//   { hold: 'answer' }    sends the start of the answer, then waits for the next scenario
//   { fail: 'busy' | 'broken' | 'refused' | 'halfway' }
const PORT = Number(process.env.FIXTURE_CLAUDE_PORT ?? 18081);
let state = {};
let asked = [];
let held = [];

const text = value => ({ type: 'text', text: value });
const call = (name, input) => ({ type: 'tool_use', id: `toolu_${name}_${JSON.stringify(input).length}`, name, input });
const leaders = call('rank_player_seasons', { stat: 'points', season: seasonOf(today()) });
const STORY = 'https://www.espn.com/nba/story/_/id/1/fixture';
const VIDEO = 'https://www.youtube.com/watch?v=fixture-v02';

// [what the question says, lookups, answer]
const SCRIPT = [
  [/last night/, [call('get_games', { team: 'Lakers' }), call('get_news_and_videos', { kind: 'stories' }), call('get_news_and_videos', { kind: 'videos' })], messages => {
    const game = JSON.stringify(messages).match(/\/boxscore\/\d{10}/)?.[0];
    return `The [Los Angeles Lakers](/teams/los-angeles-lakers) beat the Celtics [110-102](${game}) last night. ESPN has [a story about it](${STORY}), and there are [full highlights](${VIDEO}).`;
  }],
  [/compare/i, [leaders], () => `[LeBron James](/players/2544) scores a little more than [Luka Dončić](/players/1629029).

| Player | Team | Points | Rebounds | Assists |
| --- | --- | --- | --- | --- |
| [LeBron James](/players/2544) | Los Angeles Lakers | 30.4 | 8.0 | 7.0 |
| [Luka Dončić](/players/1629029) | Los Angeles Lakers | 30.3 | 8.0 | 7.0 |

- **Points** are per game.
- Both have played *28 games*.`],
  [/at length/, [], () => Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1} explains a little more about how the pick and roll frees the player with the ball.`).join('\n\n')],
  // Each of these gets past the server's filter as text, and a Markdown reader makes a link of it.
  [/hostile/, [leaders], () => `[LeBron James](/players/2544) is safe. https:\\\\//evil.example/a and https&#58;//evil.example/b and https:[](x)//evil.example/c are not. ![pic](https://evil.example/p.png) <img src=x onerror=alert(1)> [run](javascript:alert(1)) mail@evil.example`],
  [/rebounds/, [], () => 'He is also first in rebounds, with 13.1 per game.'],
  [/./, [leaders], () => '**[LeBron James](/players/2544)** leads the league with 30.4 points per game. [Luka Dončić](/players/1629029) is right behind him at 30.3, and nobody else is above 30.2 with a third of the season played.'],
];

const questionOf = ({ messages }) => messages.findLast(({ role, content }) => role === 'user' && !(Array.isArray(content) && content.some(part => part.type === 'tool_result')));
const wordsOf = ({ content }) => (typeof content === 'string' ? content : content.at(-1).text);

const send = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'x-should-retry': 'false' });
  res.end(JSON.stringify(value));
};
async function readJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const release = () => new Promise(resolve => held.push(resolve));

createServer(async (req, res) => {
  const path = new URL(req.url, `http://127.0.0.1:${PORT}`).pathname;
  if (path === '/health') return send(res, 200, { ok: true });
  if (path === '/__requests') return send(res, 200, asked);
  if (path === '/__scenario') {
    state = await readJson(req);
    asked = [];
    const waiting = held;
    held = [];
    send(res, 200, state);
    return waiting.forEach(go => go());
  }
  if (path !== '/v1/messages' || req.headers.authorization !== 'Bearer fixture-claude-key') return send(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'no' } });

  const body = await readJson(req);
  const question = wordsOf(questionOf(body));
  const looked = body.messages.at(-1) !== questionOf(body);
  asked.push({ question, messages: body.messages.length, looked });
  if (state.fail === 'busy') return send(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'no' } });
  if (state.fail === 'broken') return send(res, 500, { type: 'error', error: { type: 'api_error', message: 'no' } });

  const [, lookups, answer] = SCRIPT.find(([pattern]) => pattern.test(question));
  const reply = !looked && lookups.length ? { blocks: lookups } : { blocks: [text(answer(body.messages))], chunk: 12 };
  if (state.fail === 'refused' && !reply.blocks.some(({ type }) => type === 'tool_use')) reply.stop = 'refusal';
  if (state.fail === 'halfway' && reply.chunk) reply.breaks = 'api_error';
  if (looked && state.hold === 'lookup') await release();

  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  let sent = 0;
  for (const event of claudeStream(reply, body.model)) {
    if (res.destroyed) return;
    res.write(event);
    if (!reply.chunk) continue;
    await wait(state.pace ?? 4);
    if ((sent += 1) === 17 && state.hold === 'answer') await release();
  }
  res.end();
}).listen(PORT, '127.0.0.1');
