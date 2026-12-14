// 0.40 (feedback 3): the screen while Orbit opens (also after Ctrl+R): an animated mark, playful
// progress lines, and a tip or fun fact that changes every few seconds.
import { useEffect, useState, type CSSProperties } from 'react';
import { BrandName, OrbitLogo } from './OrbitBrand';

const STEPS = [
  'Waking up the servers…',
  'Fluffing the pillows on your chats…',
  'Counting your unread messages (no peeking)…',
  'Untangling the voice cables…',
  'Polishing the pings…',
  'Feeding the hamster that runs the host…',
  'Lining up the emoji…',
  'Almost there…',
];

const TIPS = [
  'Tip: right-click almost anything — messages, people, chats, servers — for more options.',
  'Tip: press Esc to jump back to the newest message.',
  'Tip: hold Shift while hovering a message for quick Edit, Copy, Pin and Delete.',
  'Tip: Ctrl+Shift+M mutes you and Ctrl+Shift+D deafens you, even while Orbit is in the background.',
  'Tip: right-click a chat → Pin to top to keep it in the top bar.',
  'Tip: Notes to self is a private chat with just you. Great for links and reminders.',
  'Tip: hide a chat and set a PIN (Settings → Privacy) to keep it out of sight.',
  'Tip: click the coloured dot next to your message to see who read it.',
  'Tip: right-click someone in a call → Mute for me, to stop hearing just them.',
  'Tip: the + button in the message box makes polls, and you can end or extend them later.',
  'Tip: double-click a screen share to watch it fullscreen.',
  'Tip: type @everyone in a group chat to ping the whole group.',
  'Tip: Ctrl+R reloads Orbit if something looks stuck.',
  'Tip: Settings → Sounds & notifications lets you pick (or upload) your own notification sound.',
  'Tip: only your friends see when you are online. Add friends from the Friends page.',
];

const FACTS = [
  'Fun fact: octopuses have three hearts and blue blood.',
  'Fun fact: honey never spoils — edible honey has been found in ancient Egyptian tombs.',
  'Fun fact: a day on Venus is longer than its year.',
  'Fun fact: bananas are berries, but strawberries are not.',
  'Fun fact: the Eiffel Tower grows about 15 cm taller in summer heat.',
  'Fun fact: sharks existed before trees.',
  'Fun fact: wombat poop is cube-shaped.',
  'Fun fact: there are more possible chess games than atoms in the observable universe.',
  'Fun fact: sea otters hold hands while they sleep so they don’t drift apart.',
  'Fun fact: a group of flamingos is called a flamboyance.',
  'Fun fact: your brain uses about 20% of your body’s energy.',
  'Fun fact: the first computer bug was an actual moth, found in 1947.',
  'Life tip: drink some water — your future self says thanks.',
  'Life tip: stand up and stretch for ten seconds. We’ll wait.',
  'Life tip: tell a friend something nice today.',
];

const pick = <T,>(list: T[], not?: T) => {
  const options = list.length > 1 ? list.filter((item) => item !== not) : list;
  return options[Math.floor(Math.random() * options.length)];
};

export function LoadingScreen({ name, style }: { name: string; style?: CSSProperties }) {
  const [step, setStep] = useState(0);
  const [hint, setHint] = useState(() => pick(Math.random() < 0.6 ? TIPS : FACTS));
  useEffect(() => {
    const steps = window.setInterval(
      () => setStep((current) => Math.min(current + 1, STEPS.length - 1)),
      1400,
    );
    const hints = window.setInterval(
      () => setHint((current) => pick(Math.random() < 0.6 ? TIPS : FACTS, current)),
      4500,
    );
    return () => {
      window.clearInterval(steps);
      window.clearInterval(hints);
    };
  }, []);
  return (
    <main className="loading-screen fun-loading" aria-busy="true" style={style}>
      <div className="fun-loading-mark" aria-hidden="true">
        <OrbitLogo size={150} animated />
      </div>
      <h1 className="fun-loading-title">
        Opening <BrandName name={name} />
      </h1>
      <p role="status" key={step} className="fun-loading-step">
        {STEPS[step]}
      </p>
      <p className="fun-loading-hint" key={hint}>
        {hint}
      </p>
    </main>
  );
}
