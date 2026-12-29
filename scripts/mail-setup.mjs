// Branche l'envoi d'e-mails sur Gmail : demande l'adresse et le mot de passe d'application,
// vérifie que Gmail les accepte, envoie un essai, puis remplit .env. Rien n'est affiché ni envoyé ailleurs.
//   npm run mail:setup
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createTransport } from 'nodemailer';

const FILE = '.env';

/** Lit une ligne ; `hidden` affiche des étoiles. Le collage (clic droit) marche. */
function ask(question, hidden = false) {
  process.stdout.write(question);
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    let value = '';
    stdin.setRawMode?.(true);
    stdin.setEncoding('utf8');
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\u0003') process.exit(1);
        if (c === '\r' || c === '\n') {
          stdin.off('data', onData);
          stdin.setRawMode?.(false);
          stdin.pause();
          stdout.write('\n');
          return resolve(value.trim());
        }
        if (c === '\b' || c === '\u007f') {
          if (value) stdout.write('\b \b');
          value = value.slice(0, -1);
        } else if (c >= ' ') {
          value += c;
          stdout.write(hidden ? '*' : c);
        }
      }
    };
    stdin.on('data', onData);
    stdin.resume();
  });
}

/** Remplace la ligne si elle existe (même vide), sinon l'ajoute. */
export function setEnv(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  return re.test(text) ? text.replace(re, () => line) : `${text.replace(/\s*$/, '')}\n${line}\n`;
}

async function main() {
  if (!existsSync(FILE)) throw new Error('Fichier .env introuvable : lancez la commande depuis le dossier safelens-backend.');
  console.log('Mot de passe d’application : https://myaccount.google.com/apppasswords (validation en deux étapes obligatoire)\n');
  const user = await ask('Adresse Gmail : ');
  if (!/^\S+@\S+\.\S+$/.test(user)) throw new Error('Adresse invalide.');
  // Google l'affiche en quatre groupes de quatre lettres.
  const pass = (await ask('Mot de passe d’application (16 lettres) : ', true)).replace(/\s/g, '');
  if (!/^[a-z]{16}$/i.test(pass)) throw new Error('Ce n’est pas un mot de passe d’application : il a 16 lettres, sans chiffre. Celui de votre compte Gmail ne marche pas.');

  console.log('Vérification auprès de Gmail…');
  const transport = createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass }, connectionTimeout: 15_000 });
  try {
    await transport.verify();
    await transport.sendMail({ from: `DerrickSafe <${user}>`, to: user, subject: 'DerrickSafe : envoi prêt', text: 'Les codes et les invitations partiront de cette adresse.' });
  } catch (e) {
    throw new Error(e.code === 'EAUTH' ? 'Gmail refuse cette adresse ou ce mot de passe. Créez un nouveau mot de passe d’application.' : `Gmail injoignable : ${e.message}`);
  }
  writeFileSync(FILE, setEnv(setEnv(readFileSync(FILE, 'utf8'), 'SMTP_USER', user), 'SMTP_PASS', pass));
  console.log(`\nC’est prêt. Un e-mail d’essai est parti vers ${user}.`);
}

if (process.argv[1]?.endsWith('mail-setup.mjs')) {
  main().catch((e) => {
    console.error(`\n${e.message}`);
    process.exitCode = 1;
  });
}
