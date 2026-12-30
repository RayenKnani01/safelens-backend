/** Textes des e-mails, en français, arabe et anglais. */
export type Lang = 'fr' | 'ar' | 'en';

export interface Mail {
  subject: string;
  text: string;
  html: string;
}

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Une seule ligne : un nom saisi par un inconnu ne peut pas casser le sujet ni l'en-tête. */
const line = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 120);

const lang = (l?: string): Lang => (l === 'ar' || l === 'en' ? l : 'fr');

interface Parts {
  subject: string;
  title: string;
  lines: string[];
  code?: string;
  link?: { url: string; label: string };
  foot?: string;
}

function build(l: Lang, p: Parts): Mail {
  const dir = l === 'ar' ? 'rtl' : 'ltr';
  const text = [p.title, '', ...p.lines, ...(p.code ? ['', p.code] : []), ...(p.link ? ['', `${p.link.label} : ${p.link.url}`] : []), ...(p.foot ? ['', p.foot] : []), '', 'DerrickSafe · ETAP'].join('\n');
  const para = (s: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#36505A">${escapeHtml(s)}</p>`;
  const html = `<!doctype html><html lang="${l}" dir="${dir}"><body style="margin:0;background:#EEF4F5;padding:28px 12px;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;width:100%;background:#ffffff;border-radius:16px">
<tr><td dir="ltr" style="background:#0B3C49;border-radius:16px 16px 0 0;padding:18px 28px;color:#ffffff;font-weight:bold;font-size:19px">Derrick<span style="color:#FF6B1A">Safe</span></td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;color:#0A2E38">${escapeHtml(p.title)}</h1>
${p.lines.map(para).join('\n')}
${p.code ? `<p dir="ltr" style="margin:22px 0;text-align:center;font-size:34px;font-weight:bold;letter-spacing:9px;color:#C2410C;background:#FFF3EC;border-radius:12px;padding:16px 8px">${escapeHtml(p.code)}</p>` : ''}
${p.link ? `<p style="margin:22px 0;text-align:center"><a href="${escapeHtml(p.link.url)}" style="display:inline-block;background:#C2410C;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;border-radius:10px;padding:13px 24px">${escapeHtml(p.link.label)}</a></p>` : ''}
${p.foot ? `<p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:#51686F">${escapeHtml(p.foot)}</p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
  return { subject: line(p.subject), text, html };
}

export type CodePurpose = 'signup' | 'login' | 'reset' | 'email';

const CODE: Record<Lang, Record<CodePurpose, [string, string]>> = {
  fr: {
    signup: ['Confirmez votre adresse', 'Saisissez ce code dans DerrickSafe pour envoyer votre demande de compte.'],
    login: ['Connexion depuis un nouvel appareil', 'Saisissez ce code pour vous connecter sur cet appareil.'],
    reset: ['Nouveau mot de passe', 'Saisissez ce code dans DerrickSafe pour choisir un nouveau mot de passe.'],
    email: ['Confirmez votre nouvelle adresse', 'Saisissez ce code dans DerrickSafe pour utiliser cette adresse.'],
  },
  en: {
    signup: ['Confirm your address', 'Enter this code in DerrickSafe to send your account request.'],
    login: ['Sign-in from a new device', 'Enter this code to sign in on this device.'],
    reset: ['New password', 'Enter this code in DerrickSafe to choose a new password.'],
    email: ['Confirm your new address', 'Enter this code in DerrickSafe to use this address.'],
  },
  ar: {
    signup: ['تأكيد عنوان بريدك', 'أدخل هذا الرمز في DerrickSafe لإرسال طلب إنشاء حسابك.'],
    login: ['تسجيل الدخول من جهاز جديد', 'أدخل هذا الرمز لتسجيل الدخول على هذا الجهاز.'],
    reset: ['كلمة مرور جديدة', 'أدخل هذا الرمز في DerrickSafe لاختيار كلمة مرور جديدة.'],
    email: ['تأكيد عنوانك الجديد', 'أدخل هذا الرمز في DerrickSafe لاستعمال هذا العنوان.'],
  },
};
const VALID: Record<Lang, (min: number) => string> = {
  fr: (m) => `Ce code est valable ${m} minutes. Ne le donnez à personne. Si vous n’avez rien demandé, ignorez ce message.`,
  en: (m) => `This code is valid for ${m} minutes. Do not share it. If you did not ask for it, ignore this message.`,
  ar: (m) => `هذا الرمز صالح لمدة ${m} دقائق. لا تعطه لأي شخص. إذا لم تطلب شيئًا، تجاهل هذه الرسالة.`,
};

export const templates = {
  code(l: string | undefined, purpose: CodePurpose, code: string, minutes: number): Mail {
    const k = lang(l);
    const [title, intro] = CODE[k][purpose];
    return build(k, { subject: `${code} · DerrickSafe`, title, lines: [intro], code, foot: VALID[k](minutes) });
  },

  invitation(l: string | undefined, name: string, code: string, url: string, days: number): Mail {
    const k = lang(l);
    const t = {
      fr: { title: `Bienvenue ${name}`, lines: ['Un administrateur vous a ouvert un compte DerrickSafe.', 'Choisissez votre mot de passe avec ce code. Sur le téléphone : écran de connexion, « J’ai une invitation ».'], label: 'Activer mon compte', foot: `Ce code est valable ${days} jours.` },
      en: { title: `Welcome ${name}`, lines: ['An administrator opened a DerrickSafe account for you.', 'Choose your password with this code. On the phone: sign-in screen, “I have an invitation”.'], label: 'Activate my account', foot: `This code is valid for ${days} days.` },
      ar: { title: `مرحبًا ${name}`, lines: ['فتح لك أحد المسؤولين حسابًا في DerrickSafe.', 'اختر كلمة المرور بهذا الرمز. على الهاتف: شاشة الدخول، «لدي دعوة».'], label: 'تفعيل حسابي', foot: `هذا الرمز صالح لمدة ${days} أيام.` },
    }[k];
    return build(k, { subject: `${t.title} · DerrickSafe`, title: t.title, lines: t.lines, code, link: { url, label: t.label }, foot: t.foot });
  },

  approved(l: string | undefined, name: string, url: string): Mail {
    const k = lang(l);
    const t = {
      fr: ['Votre compte est validé', `Bonjour ${name}, vous pouvez maintenant vous connecter à DerrickSafe avec votre adresse et votre mot de passe.`, 'Ouvrir DerrickSafe'],
      en: ['Your account is approved', `Hello ${name}, you can now sign in to DerrickSafe with your address and password.`, 'Open DerrickSafe'],
      ar: ['تم قبول حسابك', `مرحبًا ${name}، يمكنك الآن الدخول إلى DerrickSafe بعنوانك وكلمة المرور.`, 'فتح DerrickSafe'],
    }[k];
    return build(k, { subject: `${t[0]} · DerrickSafe`, title: t[0], lines: [t[1]], link: { url, label: t[2] } });
  },

  rejected(l: string | undefined, name: string, reason: string): Mail {
    const k = lang(l);
    const t = {
      fr: ['Votre demande de compte n’a pas été acceptée', `Bonjour ${name}, un administrateur a refusé votre demande de compte DerrickSafe.`, 'Motif', 'En cas d’erreur, contactez votre responsable HSE.'],
      en: ['Your account request was not accepted', `Hello ${name}, an administrator declined your DerrickSafe account request.`, 'Reason', 'If this is a mistake, contact your HSE manager.'],
      ar: ['لم يتم قبول طلب حسابك', `مرحبًا ${name}، رفض أحد المسؤولين طلب حسابك في DerrickSafe.`, 'السبب', 'إذا كان ذلك خطأ، اتصل بمسؤول السلامة.'],
    }[k];
    return build(k, { subject: `${t[0]} · DerrickSafe`, title: t[0], lines: [t[1], ...(reason ? [`${t[2]} : ${reason}`] : []), t[3]] });
  },

  request(name: string, email: string, note: string, url: string): Mail {
    return build('fr', {
      subject: `Demande de compte : ${name}`,
      title: 'Nouvelle demande de compte',
      lines: [`${name} (${email}) demande un accès à DerrickSafe. Son adresse est vérifiée.`, ...(note ? [`Message : ${note}`] : [])],
      link: { url, label: 'Traiter la demande' },
    });
  },

  exists(l: string | undefined): Mail {
    const k = lang(l);
    const t = {
      fr: ['Vous avez déjà un compte', 'Quelqu’un a demandé un compte DerrickSafe avec votre adresse, mais elle est déjà utilisée. Si c’était vous, connectez-vous ou utilisez « Mot de passe oublié ».', 'Sinon, ignorez ce message : rien n’a changé.'],
      en: ['You already have an account', 'Someone asked for a DerrickSafe account with your address, but it is already in use. If it was you, sign in or use “Forgot password”.', 'Otherwise ignore this message: nothing changed.'],
      ar: ['لديك حساب بالفعل', 'طلب شخص ما حسابًا في DerrickSafe بعنوانك، لكنه مستعمل بالفعل. إذا كنت أنت، سجّل الدخول أو استعمل «نسيت كلمة المرور».', 'وإلا تجاهل هذه الرسالة: لم يتغير شيء.'],
    }[k];
    return build(k, { subject: `${t[0]} · DerrickSafe`, title: t[0], lines: [t[1]], foot: t[2] });
  },

  changed(l: string | undefined, what: 'password' | 'email' | 'totp_on' | 'totp_off'): Mail {
    const k = lang(l);
    const title = {
      fr: { password: 'Votre mot de passe a changé', email: 'Votre adresse e-mail a changé', totp_on: 'Application d’authentification activée', totp_off: 'Application d’authentification désactivée' },
      en: { password: 'Your password changed', email: 'Your email address changed', totp_on: 'Authenticator app turned on', totp_off: 'Authenticator app turned off' },
      ar: { password: 'تم تغيير كلمة المرور', email: 'تم تغيير عنوان بريدك', totp_on: 'تم تفعيل تطبيق المصادقة', totp_off: 'تم إيقاف تطبيق المصادقة' },
    }[k][what];
    const body = {
      fr: 'Si ce n’était pas vous, prévenez tout de suite un administrateur DerrickSafe.',
      en: 'If this was not you, tell a DerrickSafe administrator right away.',
      ar: 'إذا لم تكن أنت، أبلغ مسؤول DerrickSafe فورًا.',
    }[k];
    return build(k, { subject: `${title} · DerrickSafe`, title, lines: [body] });
  },

  /** L'administrateur a changé l'adresse : elle sert désormais à se connecter. */
  newLogin(l: string | undefined, name: string, email: string, url: string): Mail {
    const k = lang(l);
    const t = {
      fr: ['Votre adresse de connexion a changé', `Bonjour ${name}, connectez-vous maintenant à DerrickSafe avec ${email}. Votre mot de passe reste le même.`, 'Ouvrir DerrickSafe'],
      en: ['Your sign-in address changed', `Hello ${name}, you now sign in to DerrickSafe with ${email}. Your password stays the same.`, 'Open DerrickSafe'],
      ar: ['تغيّر عنوان تسجيل الدخول', `مرحبًا ${name}، سجّل الدخول إلى DerrickSafe الآن بالعنوان ${email}. كلمة المرور لم تتغير.`, 'فتح DerrickSafe'],
    }[k];
    return build(k, { subject: `${t[0]} · DerrickSafe`, title: t[0], lines: [t[1]], link: { url, label: t[2] } });
  },

  test(): Mail {
    return build('fr', { subject: 'Test d’envoi · DerrickSafe', title: 'L’envoi d’e-mails fonctionne', lines: ['Les codes de vérification et les invitations partiront depuis cette adresse.'] });
  },
};
