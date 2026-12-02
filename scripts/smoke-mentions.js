'use strict';
// Regression tests for the mention guard on forum -> Discord mirroring.
//
// The reported bug: a forum post whose body contained the literal text
// `@everyone` was mirrored into the relay and pinged the whole guild. The bot
// holds MENTION_EVERYONE in that channel, so Discord obeyed the text. One such
// post was already mirrored, so this is not hypothetical.
//
// The guard is `allowed_mentions: {parse: []}` on EVERY send path. `parse: []`
// is what actually matters: it tells Discord to render the text but resolve no
// mentions at all. A payload that merely omits `allowed_mentions` inherits the
// client default, which is why the client default is also asserted here.
//
// Each assertion fails on the pre-fix code and passes on the fixed code.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let passed = 0;
const check = (name, fn) => {
	try {
		fn();
		passed += 1;
		console.log('  ✔ ' + name);
	} catch (err) {
		console.log('  ✘ ' + name);
		console.log('      ' + err.message);
		process.exitCode = 1;
	}
};

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const transport = read('src/discord-transport.js');

// ── the policy value itself ──────────────────────────────────────────────────
check('the transport declares a NO_MENTIONS policy', () => {
	assert.ok(/const NO_MENTIONS = /.test(transport), 'NO_MENTIONS is not defined');
});

check('the policy parses no mentions at all', () => {
	const m = transport.match(/const NO_MENTIONS = Object\.freeze\(\{([^}]*)\}\)/);
	assert.ok(m, 'NO_MENTIONS is not a frozen literal, so it can drift at runtime');
	assert.ok(/parse:\s*\[\s*\]/.test(m[1]), 'parse must be an empty array, got: ' + m[1]);
});

check('the policy does not ping a replied-to user', () => {
	const m = transport.match(/const NO_MENTIONS = Object\.freeze\(\{([^}]*)\}\)/);
	assert.ok(m, 'NO_MENTIONS is not a frozen literal');
	assert.ok(/repliedUser:\s*false/.test(m[1]), 'repliedUser must be false, got: ' + m[1]);
});

// ── the client default is a second line of defence ───────────────────────────
check('the discord client default is the same policy', () => {
	assert.ok(/allowedMentions:\s*NO_MENTIONS/.test(transport),
		'a send path added later would otherwise fall back to pinging everyone');
});

// ── every send path carries it explicitly ────────────────────────────────────
check('the webhook path passes allowed_mentions', () => {
	assert.ok(/webhook\.send\(\{[^}]*allowed_mentions:\s*NO_MENTIONS/.test(transport),
		'the webhook send (the normal forum->Discord path) is unguarded');
});

check('the channel.send path passes allowedMentions', () => {
	assert.ok(/channel\.send\(\{[^}]*allowedMentions:\s*NO_MENTIONS/.test(transport),
		'the channel.send fallback is unguarded');
});

check('the raw REST fallback passes allowed_mentions', () => {
	assert.ok(/\/channels\/\$\{threadId\}\/messages`,\s*\{\s*body:\s*\{\s*content:\s*chunk,\s*allowed_mentions:\s*NO_MENTIONS/.test(transport),
		'the REST fallback is unguarded');
});

check('the forum thread starter passes allowed_mentions', () => {
	assert.ok(/const starter = \{[^}]*allowed_mentions:\s*NO_MENTIONS/.test(transport),
		'the thread starter carries the post body and is unguarded');
});

// ── nothing may send a bare string anymore ───────────────────────────────────
check('no send path is left as a bare string payload', () => {
	// A bare `send(chunk)` silently uses the client default. That is survivable
	// only because the default is guarded, but it hides the intent and would
	// break the moment someone constructs a second client.
	assert.ok(!/await channel\.send\(chunk\)/.test(transport), 'bare channel.send(chunk) is back');
	assert.ok(!/await webhook\.send\(\{ content: chunk, username: webhookName, avatarURL: webhookAvatar \|\| undefined \}\)/.test(transport),
		'an unguarded webhook payload is back');
});

// ── the guard must survive the round trip through discord.js ─────────────────
// discord.js renames the option on the wire: `allowedMentions` -> `allowed_mentions`
// and `repliedUser` -> `replied_user`. Verified against the installed version so
// a dependency bump that renames either key fails here rather than in production.
const payloadSrc = (() => {
	try {
		return fs.readFileSync(path.join(ROOT, 'node_modules/discord.js/src/structures/MessagePayload.js'), 'utf8');
	} catch (err) {
		return '';
	}
})();

check('discord.js still maps allowedMentions onto the wire field', () => {
	if (!payloadSrc) {
		console.log('      (skipped: discord.js sources not present)');
		return;
	}
	assert.ok(/allowed_mentions:/.test(payloadSrc), 'discord.js no longer emits allowed_mentions');
	assert.ok(/repliedUser/.test(payloadSrc), 'discord.js no longer accepts repliedUser');
});

console.log(`\n${passed} checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
