// 0.62 (Day 1 #6): the rules of Connect Four, word chain and trivia, used by the host (which decides) and the app.

export const C4_COLUMNS = 7;
export const C4_ROWS = 6;

/** The cell a disc dropped in `column` lands in (row 0 is the top), or -1 when the column is full. */
export function dropCell(board: string[], column: number) {
  for (let row = C4_ROWS - 1; row >= 0; row--) if (!board[row * C4_COLUMNS + column]) return row * C4_COLUMNS + column;
  return -1;
}

/** The four (or more) cells in a row through `cell`, or null. */
export function connectFourLine(board: string[], cell: number) {
  const mark = board[cell];
  if (!mark) return null;
  const row = Math.floor(cell / C4_COLUMNS);
  const column = cell % C4_COLUMNS;
  for (const [dr, dc] of [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ]) {
    const line = [cell];
    for (const sign of [1, -1])
      for (let step = 1; step < 4; step++) {
        const r = row + dr * step * sign;
        const c = column + dc * step * sign;
        if (r < 0 || r >= C4_ROWS || c < 0 || c >= C4_COLUMNS || board[r * C4_COLUMNS + c] !== mark) break;
        line.push(r * C4_COLUMNS + c);
      }
    if (line.length >= 4) return line.sort((a, b) => a - b);
  }
  return null;
}

/** A word for word chain: letters only (any language), 2–24 of them, lower case. */
export const chainWord = (word: string) => word.trim().toLocaleLowerCase();
/** Why this word can't come next (or null when it can). */
export function chainProblem(previous: string[], word: string) {
  const next = chainWord(word);
  if (!/^\p{L}{2,24}$/u.test(next)) return 'One word, letters only (2 to 24)';
  const last = previous.at(-1);
  if (last && [...next][0] !== [...last].at(-1)) return `It has to start with “${[...last].at(-1)!.toLocaleUpperCase()}”`;
  if (previous.includes(next)) return 'That word was already used';
  return null;
}

export type TriviaQuestion = { text: string; choices: [string, string, string, string]; answer: 0 | 1 | 2 | 3 };
/** General-knowledge questions (the first choice listed below is not always the answer; `answer` is). */
export const TRIVIA: TriviaQuestion[] = [
  { text: 'Which planet is known as the Red Planet?', choices: ['Venus', 'Mars', 'Jupiter', 'Mercury'], answer: 1 },
  { text: 'How many continents are there?', choices: ['5', '6', '7', '8'], answer: 2 },
  { text: 'What is the largest ocean on Earth?', choices: ['Atlantic', 'Indian', 'Arctic', 'Pacific'], answer: 3 },
  { text: 'What gas do plants take in from the air?', choices: ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Helium'], answer: 1 },
  { text: 'How many sides does a hexagon have?', choices: ['5', '6', '7', '8'], answer: 1 },
  { text: 'What is the capital of Japan?', choices: ['Tokyo', 'Kyoto', 'Osaka', 'Seoul'], answer: 0 },
  { text: 'What is the boiling point of water at sea level in °C?', choices: ['90', '100', '110', '120'], answer: 1 },
  { text: 'Which animal is the largest mammal?', choices: ['Elephant', 'Blue whale', 'Giraffe', 'Hippo'], answer: 1 },
  { text: 'How many minutes are in a day?', choices: ['1,240', '1,440', '1,640', '2,400'], answer: 1 },
  { text: 'What is the hardest natural material?', choices: ['Gold', 'Iron', 'Diamond', 'Quartz'], answer: 2 },
  { text: 'Which country has the most people?', choices: ['India', 'USA', 'Russia', 'Brazil'], answer: 0 },
  { text: 'What is 12 × 12?', choices: ['124', '132', '144', '156'], answer: 2 },
  { text: 'Which is the longest river in Africa?', choices: ['Congo', 'Niger', 'Zambezi', 'Nile'], answer: 3 },
  { text: 'What do bees make?', choices: ['Milk', 'Honey', 'Silk', 'Wax only'], answer: 1 },
  { text: 'How many players does a football (soccer) team have on the pitch?', choices: ['9', '10', '11', '12'], answer: 2 },
  { text: 'What is the chemical symbol for gold?', choices: ['Go', 'Gd', 'Au', 'Ag'], answer: 2 },
  { text: 'Which instrument has 88 keys?', choices: ['Piano', 'Guitar', 'Violin', 'Flute'], answer: 0 },
  { text: 'What is the smallest prime number?', choices: ['0', '1', '2', '3'], answer: 2 },
  { text: 'Which planet has the most famous rings?', choices: ['Saturn', 'Neptune', 'Earth', 'Mars'], answer: 0 },
  { text: 'In which continent is Egypt?', choices: ['Asia', 'Africa', 'Europe', 'South America'], answer: 1 },
  { text: 'How many legs does a spider have?', choices: ['6', '8', '10', '12'], answer: 1 },
  { text: 'What is the frozen form of water called?', choices: ['Steam', 'Ice', 'Fog', 'Dew'], answer: 1 },
  { text: 'Which colour do you get mixing blue and yellow?', choices: ['Purple', 'Orange', 'Green', 'Brown'], answer: 2 },
  { text: 'What is the capital of France?', choices: ['Lyon', 'Paris', 'Nice', 'Marseille'], answer: 1 },
  { text: 'How many hours are in a week?', choices: ['148', '158', '168', '178'], answer: 2 },
  { text: 'Which organ pumps blood around the body?', choices: ['Lungs', 'Liver', 'Heart', 'Kidneys'], answer: 2 },
  { text: 'What is the tallest mountain above sea level?', choices: ['K2', 'Everest', 'Kilimanjaro', 'Denali'], answer: 1 },
  { text: 'Which language has the most native speakers?', choices: ['English', 'Spanish', 'Mandarin Chinese', 'Hindi'], answer: 2 },
  { text: 'What is the square root of 81?', choices: ['7', '8', '9', '10'], answer: 2 },
  { text: 'Which bird is a symbol of peace?', choices: ['Eagle', 'Dove', 'Crow', 'Owl'], answer: 1 },
  { text: 'What is the main language of Brazil?', choices: ['Spanish', 'Portuguese', 'French', 'English'], answer: 1 },
  { text: 'How many days are in a leap year?', choices: ['364', '365', '366', '367'], answer: 2 },
  { text: 'Which metal is liquid at room temperature?', choices: ['Mercury', 'Lead', 'Tin', 'Zinc'], answer: 0 },
  { text: 'What is the largest desert (hot) on Earth?', choices: ['Gobi', 'Kalahari', 'Sahara', 'Arabian'], answer: 2 },
  { text: 'How many strings does a standard guitar have?', choices: ['4', '5', '6', '7'], answer: 2 },
  { text: 'Which shape has three sides?', choices: ['Square', 'Triangle', 'Circle', 'Pentagon'], answer: 1 },
  { text: 'What is the capital of Egypt?', choices: ['Cairo', 'Alexandria', 'Giza', 'Luxor'], answer: 0 },
  { text: 'Which planet is closest to the Sun?', choices: ['Venus', 'Earth', 'Mercury', 'Mars'], answer: 2 },
  { text: 'What do you call a baby cat?', choices: ['Puppy', 'Kitten', 'Cub', 'Foal'], answer: 1 },
  { text: 'How many seconds are in an hour?', choices: ['360', '3,600', '6,000', '36,000'], answer: 1 },
];
export const TRIVIA_ROUNDS = 8;
export const TRIVIA_ROUND_MS = 15_000;
/** Points for a right answer: 10, plus up to 5 for answering fast. */
export const triviaPoints = (msLeft: number) => 10 + Math.round((5 * Math.max(0, Math.min(msLeft, TRIVIA_ROUND_MS))) / TRIVIA_ROUND_MS);
