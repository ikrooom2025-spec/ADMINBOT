const { Client, GatewayIntentBits, SlashCommandBuilder, REST, Routes } = require('discord.js');
const fs = require('fs');
const path = require('path');

// Files paths
const CONFIG_PATH = path.join(__dirname, 'config.json');
const POINTS_PATH = path.join(__dirname, 'points.json');

// Default config - read from env vars or file
let config = {
  token: "",
  clientId: "",
  guildId: "",
  pointsPerHour: 60,
  redeemCost: 60,
  licenseSalt: "VOLT_SECRET_KEY_SALT_987654321_PRO_SECURITY"
};

// Load config from env vars (Railway)
if (process.env.DISCORD_TOKEN) config.token = process.env.DISCORD_TOKEN;
if (process.env.CLIENT_ID) config.clientId = process.env.CLIENT_ID;
if (process.env.GUILD_ID) config.guildId = process.env.GUILD_ID;

// Load config from file (local development) - overrides env if exists
if (fs.existsSync(CONFIG_PATH)) {
  try {
    const fileConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (fileConfig.token) config.token = fileConfig.token;
    if (fileConfig.clientId) config.clientId = fileConfig.clientId;
    if (fileConfig.guildId) config.guildId = fileConfig.guildId;
  } catch(e) {}
}

// Load points DB
let pointsDb = {};
if (fs.existsSync(POINTS_PATH)) {
  pointsDb = JSON.parse(fs.readFileSync(POINTS_PATH, 'utf8'));
}

function savePoints() {
  fs.writeFileSync(POINTS_PATH, JSON.stringify(pointsDb, null, 2), 'utf8');
}

// Initialize Bot Client
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers
  ]
});

// Cryptographic hash for license verification
function hashString(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0, ch; i < str.length; i++) {
    ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function generateFreeLicense() {
  const randomId = Math.random().toString(36).substring(2, 10).toLowerCase();
  const expiryTime = Date.now() + (3 * 60 * 60 * 1000); // 3 hours
  const payload = 'FREE|' + randomId + '|' + expiryTime;
  const signature = hashString(payload + '|' + config.licenseSalt);
  return `FREE-${randomId}-${expiryTime}-${signature}`;
}

// Track active voice members periodically
setInterval(() => {
  client.guilds.cache.forEach(guild => {
    guild.voiceStates.cache.forEach(voiceState => {
      // Exclude bots and members who are alone or in AFK channel
      const member = voiceState.member;
      if (!member || member.user.bot) return;
      if (voiceState.channelId === guild.afkChannelId) return; // ignore AFK channel

      // If user is deafened, optional block (let's count any user in voice to be simple and user-friendly)
      const userId = member.id;
      if (!pointsDb[userId]) {
        pointsDb[userId] = { username: member.user.username, points: 0 };
      }
      
      // Award 1 point per minute
      pointsDb[userId].points += 1;
    });
  });
  savePoints();
}, 60 * 1000); // Runs every 60 seconds (1 minute)

// Define commands
const commands = [
  new SlashCommandBuilder()
    .setName('points')
    .setDescription('Show your current Voice points balance'),
  new SlashCommandBuilder()
    .setName('redeem')
    .setDescription('Redeem 60 points for a 3-hour Free trial License Key')
].map(command => command.toJSON());

// Register commands
client.once('ready', async () => {
  console.log(`Bot logged in as ${client.user.tag}!`);
  
  const rest = new REST({ version: '10' }).setToken(config.token);
  try {
    console.log('Started refreshing application (/) commands.');
    if (config.guildId && config.guildId !== "YOUR_DISCORD_GUILD_ID") {
      await rest.put(
        Routes.applicationGuildCommands(config.clientId, config.guildId),
        { body: commands }
      );
      console.log('Successfully reloaded application (/) commands for guild.');
    } else {
      await rest.put(
        Routes.applicationCommands(config.clientId),
        { body: commands }
      );
      console.log('Successfully reloaded global application (/) commands.');
    }
  } catch (error) {
    console.error(error);
  }
});

// Handle Interactions
client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand()) return;

  const userId = interaction.user.id;
  const username = interaction.user.username;

  if (interaction.commandName === 'points') {
    const userBalance = pointsDb[userId]?.points || 0;
    await interaction.reply({
      content: `📊 **${username}**, your current points: **${userBalance} points**.\n*(You earn 1 point per minute spent in voice channels. Need 60 points for a key!)*`,
      ephemeral: true
    });
  }

  if (interaction.commandName === 'redeem') {
    const userBalance = pointsDb[userId]?.points || 0;
    if (userBalance < config.redeemCost) {
      return interaction.reply({
        content: `❌ You do not have enough points. You need **${config.redeemCost} points** (60 minutes in voice), but you currently have **${userBalance} points**.`,
        ephemeral: true
      });
    }

    // Deduct points
    pointsDb[userId].points -= config.redeemCost;
    savePoints();

    // Generate license key
    const licenseKey = generateFreeLicense();

    // Send DM to user
    try {
      await interaction.user.send({
        content: `🎉 **Thank you for participating!**\nHere is your **3-hour FREE trial key**:\n\`\`\`\n${licenseKey}\n\`\`\`\nPaste this key in the **Settings** or **Lock Screen** of the Kick Chat Bot extension to activate it!`
      });
      await interaction.reply({
        content: `✅ Successfully redeemed **${config.redeemCost} points**! Your new key has been sent to your DMs. Check your direct messages! 📩`,
        ephemeral: true
      });
    } catch (err) {
      // Revert points if DM fails
      pointsDb[userId].points += config.redeemCost;
      savePoints();
      await interaction.reply({
        content: `❌ Could not send you a DM with the key. Please make sure your DMs are open on this server and try again. (Your points have been refunded)`,
        ephemeral: true
      });
    }
  }
});

// Login
if (config.token && config.token !== "YOUR_DISCORD_BOT_TOKEN") {
  client.login(config.token);
} else {
  console.log("Please set your discord bot token in config.json and restart the bot.");
}
