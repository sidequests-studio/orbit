// 0.81.1 (security): passwords that leaked lists and guessing bots try first are refused at sign-up and when changing
// a password: the most common ones, a common word with numbers or symbols around it, one character repeated, runs
// like 1234567890 or qwertyuiop, a short pattern repeated, and the username itself. Offline on purpose: the server
// sends nothing anywhere to check a password.

/** Words that top every leaked-password list; with digits or symbols around them they're still guessed first. */
const COMMON_WORDS = [
  'password',
  'passw0rd',
  'pa55word',
  'qwerty',
  'azerty',
  'iloveyou',
  'letmein',
  'welcome',
  'admin',
  'administrator',
  'login',
  'dragon',
  'monkey',
  'football',
  'baseball',
  'soccer',
  'sunshine',
  'princess',
  'shadow',
  'master',
  'superman',
  'batman',
  'starwars',
  'trustno1',
  // 0.81.1 (security): the number tail is stripped before the word check, which eats trustno1's "1".
  'trustno',
  'whatever',
  'freedom',
  'hello',
  'charlie',
  'michael',
  'jordan',
  'mustang',
  'secret',
  'computer',
  'internet',
  'minecraft',
  'pokemon',
  'fortnite',
  'roblox',
  'discord',
  'orbit',
  'nexus',
  'changeme',
  'default',
  'abc',
  'test',
  'guest',
  'user',
  'love',
  'god',
  'money',
  'summer',
  'winter',
  'spring',
  'autumn',
  'january',
  'december',
  'chocolate',
  'cookie',
  'flower',
  'killer',
  'gamer',
  'samsung',
  'iphone',
  'google',
  'facebook',
  'instagram',
  'youtube',
  'tiktok',
  'liverpool',
  'chelsea',
  'arsenal',
  'barcelona',
  'realmadrid',
  'blink182',
  'zaq12wsx',
  'qazwsx',
  'asdfgh',
  'zxcvbn',
  '1q2w3e4r',
  '1qaz2wsx',
  'q1w2e3r4',
];

/** Whole passwords (lowercased) from the top of the leaked lists that are 10 characters or more. */
const COMMON_PASSWORDS = new Set([
  '1234567890',
  '0987654321',
  '1q2w3e4r5t',
  '1q2w3e4r5t6y',
  'qwertyuiop',
  'qwerty1234',
  'qwerty123456',
  '1234qwer',
  'asdfghjkl',
  'asdfghjkl;',
  'zxcvbnm123',
  'password123',
  'password1234',
  'password12',
  'iloveyou12',
  'iloveyou123',
  'abcd123456',
  'abc1234567',
  '123456789a',
  'a123456789',
  '1234567890a',
  'qwe123qwe123',
  '11111111111',
  '123123123123',
  '1029384756',
  '147258369',
  '1472583690',
  '9876543210',
  'zaq12wsxcde3',
  '1qaz2wsx3edc',
  'q1w2e3r4t5',
  'q1w2e3r4t5y6',
  'passwordpassword',
  'letmein123',
  'welcome123',
  'admin12345',
  'administrator',
  'changeme123',
  'football123',
  'baseball123',
  'princess123',
  'sunshine123',
  'starwars123',
]);

const SEQUENCES = [
  '0123456789',
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  '1qaz2wsx3edc4rfv',
];
const MIN_FREE_RUN = 4;

/** True when `text` is a run along one of SEQUENCES (forwards or backwards) of at least MIN_FREE_RUN characters. */
function isSequence(text: string): boolean {
  if (text.length < MIN_FREE_RUN) return false;
  return SEQUENCES.some((sequence) => {
    const reversed = [...sequence].reverse().join('');
    return sequence.includes(text) || reversed.includes(text);
  });
}

/** True when the whole text is one piece (up to half its length) repeated, like "abcabcabca" or "adminadmin". */
function isRepeatedPattern(text: string): boolean {
  for (let size = 1; size <= text.length / 2; size++) {
    const piece = text.slice(0, size);
    if (text.length >= size * 2 && piece.repeat(Math.ceil(text.length / size)).slice(0, text.length) === text)
      return true;
  }
  return false;
}

/** `text` with the usual look-alike characters turned back into letters; `one` is the letter "1" stands for. */
function deleet(text: string, one: string): string {
  return text
    .replace(/[@4]/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, one)
    .replace(/3/g, 'e')
    .replace(/[5$]/g, 's')
    .replace(/7/g, 't');
}

/** Why `password` is too easy to guess, or null when it's fine. `username` is the account's (or wanted) name. */
export function weakPasswordReason(password: string, username = ''): string | null {
  const lower = password.toLowerCase();
  const letters = lower.replace(/[^a-z0-9]/g, '');
  const core = lower.replace(/^[^a-z]+|[^a-z]+$/g, '');
  const name = username.trim().toLowerCase();
  // 0.81.1 (security): "P@ssw0rd12" is "password" too. The number tail goes first, so its digits aren't read as
  // letters, and "1" is tried as both i and l.
  const plain = ['i', 'l'].map((one) =>
    deleet(lower.replace(/[^a-z]+$/, ''), one).replace(/^[^a-z]+|[^a-z]+$/g, ''),
  );
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(letters))
    return 'That password is on lists of leaked passwords. Choose something less common.';
  if (
    COMMON_WORDS.includes(core) ||
    plain.some((word) => COMMON_WORDS.includes(word)) ||
    COMMON_WORDS.includes(letters.replace(/\d+$/, ''))
  )
    return 'That password is a common word with numbers or symbols added, which guessing bots try first. Choose something less common.';
  // 0.81.1 (security): "asdfghjkl1" or "12345678910" is still a run with a stray character or two at its ends, so
  // the run and repeat checks also look at the password with up to 2 end characters dropped. The 8-character floor
  // keeps a short run inside a longer passphrase allowed.
  const end = letters.length;
  const stems = [
    letters,
    letters.slice(1),
    letters.slice(2),
    letters.slice(0, end - 1),
    letters.slice(0, end - 2),
    letters.slice(1, end - 1),
    core,
  ];
  if (
    isRepeatedPattern(lower) ||
    isSequence(letters) ||
    stems.some((stem) => stem.length >= 8 && (isSequence(stem) || isRepeatedPattern(stem)))
  )
    return 'That password is a repeated or keyboard pattern. Choose something less predictable.';
  if (name.length >= 3 && lower.includes(name)) return 'Your password can’t contain your username.';
  return null;
}
