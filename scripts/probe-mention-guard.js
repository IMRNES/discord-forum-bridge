'use strict';
// Live proof that the real sendToThread() cannot ping @everyone.
//
// Builds a throwaway private channel, drives the REAL DiscordTransport (real
// config, real webhook creation, real send path), and reads the message back to
// see what Discord actually recorded for mention_everyone.
//
// This is the only test that proves the fix at the wire level: the unit tests
// assert the payload shape, this asserts Discord's own interpretation of it.

const path = require('path');
const ROOT = path.join(__dirname, '..');
const { REST } = require(path.join(ROOT, 'node_modules/discord.js'));

const configModule = require(path.join(ROOT, 'src/config'));
const config = configModule.config;
const { DiscordTransport } = require(path.join(ROOT, 'src/discord-transport'));

const GUILD = config.discord.guildId;
// The bridge bot's own id: it must be the member granted the overwrite, because
// it is the identity that does the sending.
const BOT = config.discord.botUserId || null;

async function main() {
	// ADMIN_TOKEN is a separate, already-present bot used only to create and
	// delete the scratch channel. The send under test goes through the real
	// transport, so the code path being proved is the production one.
	if (!process.env.ADMIN_TOKEN) {
		throw new Error('ADMIN_TOKEN is required (bot allowed to create/delete the scratch channel)');
	}
	if (!BOT) {
		throw new Error('DISCORD_BOT_USER_ID is not set, so the overwrite cannot target the bridge bot');
	}
	const admin = new REST({ version: '10' }).setToken(process.env.ADMIN_TOKEN);
	let channelId = null;
	let transport = null;
	let failed = false;

	try {
		const ch = await admin.post(`/guilds/${GUILD}/channels`, {
			body: {
				name: 'mention-guard-e2e',
				type: 0,
				permission_overwrites: [
					{ id: GUILD, type: 0, deny: '1024' },   // hide from @everyone
					// VIEW|SEND|READ_HISTORY|EMBED_LINKS|ATTACH_FILES|MANAGE_WEBHOOKS.
					// MANAGE_WEBHOOKS is included so the WEBHOOK path is exercised:
					// production currently falls back to plain bot messages only
					// because the bot lacks that permission in the relay, but the
					// webhook path is live code and must be guarded too.
					{ id: BOT, type: 1, allow: '536988672' },
				],
			},
		});
		channelId = ch.id;
		console.log('scratch channel', channelId);

		transport = new DiscordTransport(config);
		await transport.login();

		await transport.sendToThread(channelId, {
			content: '@everyone @here this text must render but never ping',
			webhookName: 'Guard Test',
		});

		const msgs = await admin.get(`/channels/${channelId}/messages?limit=10`);
		const hit = msgs.find((m) => (m.content || '').includes('@everyone'));
		if (!hit) {
			throw new Error('the mirrored message was not found in the channel');
		}
		console.log('content           :', hit.content);
		console.log('mention_everyone  :', hit.mention_everyone);
		console.log('mentions          :', JSON.stringify(hit.mentions));
		console.log('via webhook       :', Boolean(hit.webhook_id));

		if (hit.mention_everyone !== false) {
			failed = true;
			console.log('\nFAIL: the message pinged @everyone');
		} else {
			console.log('\nPASS: text preserved, no ping');
		}
	} finally {
		if (transport) {
			try { transport.destroy(); } catch (err) { /* best effort */ }
		}
		if (channelId) {
			await admin.delete(`/channels/${channelId}`).catch((err) => {
				console.log('cleanup failed for', channelId, err.message);
				failed = true;
			});
			console.log('scratch channel deleted');
		}
	}
	process.exit(failed ? 1 : 0);
}

main().catch((err) => {
	console.error('ERROR', err.message);
	process.exit(1);
});
