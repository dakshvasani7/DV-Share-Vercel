import { STORE_KIND } from './lib/store.js';
import { send } from './lib/http.js';

export default function handler(req, res) {
  send(res, 200, {
    ok: true,
    app: 'dropbeam',
    store: STORE_KIND,
    turn: Boolean(process.env.TURN_URL),
    time: new Date().toISOString(),
  });
}
