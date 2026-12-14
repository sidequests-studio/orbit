// 0.59 (#26): the decoy PIN. Typed instead of your real PIN, it opens made-up chats (made here, the same each
// time for your account) in place of your hidden ones. Nothing about them goes to the server; what you type in
// them stays on this PC.
import { useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import type { Conversation, User } from '../shared/types';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';

export const isDecoyId = (id: string | null | undefined) => !!id && id.startsWith('decoy-');

type Line = [who: number, text: string, hoursAgo: number];
// 0.59 bugs (#10): every made-up chat is with friends (one was "Mum").
const CHATS: { name: string; group: boolean; people: string[]; lines: Line[] }[] = [
  {
    name: 'Alex',
    group: false,
    people: ['Alex'],
    lines: [
      [1, 'Did you get home ok last night?', 50],
      [0, 'Yeah all good', 49.5],
      [1, 'Movie on Sunday? Jess is coming too', 30],
      [0, 'Sounds good 👍 what time?', 29],
      [1, 'Around 6. Bring the snacks you owe me 😂', 28.8],
      [0, 'Will do', 28.5],
    ],
  },
  {
    name: 'Friends',
    group: true,
    people: ['Priya', 'Tom'],
    lines: [
      [1, 'Anyone free on Friday?', 70],
      [2, 'Me after 5', 69],
      [0, 'Same. Pizza place at 6?', 68],
      [1, 'Yes! I’ll book a table', 67.5],
      [2, 'Can someone send the address again', 20],
      [1, 'It’s the one next to the cinema', 19.6],
    ],
  },
  {
    name: 'Sam',
    group: false,
    people: ['Sam'],
    lines: [
      [1, 'Are you still up for football on Saturday?', 45],
      [0, 'Yeah! Same place?', 44],
      [1, 'Yep, 2pm. Bring water, it’s supposed to be hot', 43.7],
      [0, '👌', 43.5],
    ],
  },
  {
    name: 'The squad',
    group: true,
    people: ['Ellie', 'Marcus'],
    lines: [
      [1, 'Game night vote: board games or Mario Kart?', 90],
      [2, 'Mario Kart please 🙏', 88],
      [0, 'Either is fine with me', 87],
      [1, 'Mario Kart wins. Moved to the 14th', 40],
    ],
  },
  {
    name: 'Gym buddy',
    group: false,
    people: ['Jordan'],
    lines: [
      [1, 'Leg day tomorrow?', 30],
      [0, 'Ugh fine. 7am?', 29.5],
      [1, 'Make it 7:30', 29.4],
      [0, 'Deal', 29.2],
    ],
  },
];
function seedOf(text: string) {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}
const fakeUser = (id: string, name: string): User => ({
  id,
  username: name.toLowerCase().replace(/[^a-z]+/g, ''),
  displayName: name,
  bio: '',
  avatarUrl: null,
  bannerUrl: null,
  status: 'invisible',
  activityText: '',
  activityExpiresAt: null,
  createdAt: Date.UTC(2025, 0, 1),
});
/** Three made-up chats, the same ones each time for this account. */
export function decoyConversations(me: User, now = Date.now()): Conversation[] {
  const start = seedOf(me.id) % CHATS.length;
  return [0, 1, 2].map((offset) => {
    const index = (start + offset * 2) % CHATS.length;
    const chat = CHATS[index];
    const members = [me, ...chat.people.map((name, person) => fakeUser(`decoy-u-${index}-${person}`, name))];
    const latest = Math.min(...chat.lines.map((line) => line[2]));
    return {
      id: `decoy-${index}`,
      name: chat.group ? chat.name : null,
      kind: chat.group ? 'group' : 'dm',
      members,
      muted: false,
      hidden: true,
      unread: 0,
      mentions: 0,
      lastMessageAt: now - latest * 3_600_000,
      ownerId: me.id,
      iconUrl: null,
    } satisfies Conversation;
  });
}

const sentKey = (meId: string, chatId: string) => `orbit-decoy:${meId}:${chatId}`;
function readSent(meId: string, chatId: string): { text: string; at: number }[] {
  try {
    const value = JSON.parse(localStorage.getItem(sentKey(meId, chatId)) ?? '[]');
    return Array.isArray(value) ? value.slice(-200) : [];
  } catch {
    return [];
  }
}
const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

/** A made-up chat, drawn like a real one. */
export function DecoyChat({ conversation, me }: { conversation: Conversation; me: User }) {
  const index = Number(conversation.id.slice('decoy-'.length));
  const chat = CHATS[index] ?? CHATS[0];
  const [sent, setSent] = useState(() => readSent(me.id, conversation.id));
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const now = useRef(Date.now()).current;
  const messages = [
    ...chat.lines.map(([who, line, hoursAgo]) => ({
      author: who === 0 ? me : (conversation.members[who] ?? me),
      text: line,
      at: now - hoursAgo * 3_600_000,
    })),
    ...sent.map((entry) => ({ author: me, text: entry.text, at: entry.at })),
  ].sort((a, b) => a.at - b.at);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [sent.length]);
  function send() {
    const body = text.trim();
    if (!body) return;
    const next = [...sent, { text: body.slice(0, 2000), at: Date.now() }].slice(-200);
    try {
      localStorage.setItem(sentKey(me.id, conversation.id), JSON.stringify(next));
    } catch {
      // Shown for now anyway.
    }
    setSent(next);
    setText('');
  }
  return (
    <div className="message-area decoy-chat">
      <div className="message-main">
        <div className="decoy-list" ref={list}>
          {messages.map((message, position) => {
            const previous = messages[position - 1];
            const newDay = !previous || day.format(previous.at) !== day.format(message.at);
            const grouped =
              !newDay && previous?.author.id === message.author.id && message.at - previous.at < 5 * 60_000;
            return (
              <div key={position} className="message-block">
                {newDay && (
                  <div className="date-divider">
                    <span>{day.format(message.at)}</span>
                  </div>
                )}
                <div
                  className={`message-row ${grouped ? 'grouped' : ''} ${message.author.id === me.id ? 'mine' : ''}`}
                >
                  <div className="message-avatar">
                    {grouped ? (
                      <span className="hover-time">{time.format(message.at)}</span>
                    ) : (
                      <Avatar user={message.author} />
                    )}
                  </div>
                  <div className="message-content">
                    {!grouped && (
                      <div className="message-meta">
                        <strong className="message-author-button">{message.author.displayName}</strong>
                        <time>{time.format(message.at)}</time>
                      </div>
                    )}
                    <div className="markdown-body">
                      <p>{message.text}</p>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="composer-shell">
          <div className="composer-box">
            <textarea
              rows={1}
              value={text}
              aria-label="Message"
              placeholder={`Message ${conversation.name ?? conversation.members.find((member) => member.id !== me.id)?.displayName ?? ''}`}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  send();
                }
              }}
            />
            <Button className="send-button" title="Send message" disabled={!text.trim()} onClick={send}>
              <Send size={17} />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
