// 0.78 (Day 2 item 14): split out of Workspace.tsx — the Settings dialog, its sections and navigation.
import {
  UserRound,
  Award,
  ShieldCheck,
  MonitorSmartphone,
  Users,
  Palette,
  Smile,
  Bell,
  Moon,
  Shield,
  Lock as LockIcon,
  KeyRound,
  Mic,
  Keyboard,
  MonitorUp,
  Globe,
  Laptop,
  Gamepad2,
  RefreshCw,
  ArrowDownToLine,
  Radar,
  Send,
  HardDrive,
  LifeBuoy,
  Activity,
  UserPlus,
  Bug,
  Flag,
  DatabaseBackup,
  PinOff,
  Pin,
  Sparkles,
  LogOut,
  Copy,
  Trash2,
  Smartphone,
  FileDown,
  Scale,
} from 'lucide-react';
import { useState, type RefObject, useEffect, Fragment, useRef, useCallback } from 'react';
import {
  sendWhenBackOnline,
  setSendWhenBackOnline,
  getCachedAttachmentLimitMiB,
  getCachedAttachmentUsage,
  clearCachedAttachments,
  MAX_CACHED_ATTACHMENT_LIMIT_MIB,
  setCachedAttachmentLimitMiB,
} from '../offline';
import { useSettingsSection, useSettingsDraftHost, SettingsDraftProvider } from '../settingsDraft';
import {
  useSettingsSections,
  jumpToSettingsSection,
  settingsSectionOffset,
  useSettingsTopic,
  useQuickSettings,
  QUICK_MAX,
  useAutosave,
  SettingsTopicBar,
  switchRowOf,
  switchLabel,
  startSwitchDrag,
  endSwitchDrag,
  SettingsHome,
  SettingsAutosaveNote,
} from '../settingsHome';
import { useUI } from '../store';
import { t, LANGUAGES, savedLanguage } from '../i18n';
import { motion } from 'motion/react';
import { type Bootstrap, type AvatarShape, type User } from '../../shared/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCustomTheme,
  Swatches,
  ACCENT_SWATCHES,
  ThemePreview,
  STARTER_COLORS,
  CustomThemeSettings,
} from '../customTheme';
import { useAccounts, accountMenu, AccountsSettings } from '../accounts';
import {
  useLookMode,
  useLook,
  LOOK_TOPIC,
  useLookFilter,
  LookModeSwitch,
  LookPreview,
  LookSimple,
  LookEverythingTop,
} from '../lookStyles';
import { useMediaPreferences, saveMediaPreferences, readMediaPreferences } from '../mediaPreferences';
import { useFocus, focusActive, inQuietHours, FocusSettings } from '../focus';
import { openContextMenu, promptText, openMenuAt, copyText } from '../overlays';
import { api, patch } from '../api';
import { MAX_PROFILE_IMAGE_BYTES, MAX_ATTACHMENT_SIZE_LABEL } from '../../shared/fileLimits';
import { Modal } from '../ui/Modal';
import { commandKeyName } from '../keybinds';
import { TOUCH_ONLY } from '../desktop';
import { Button } from '../ui/button';
import { Avatar } from '../ui/Avatar';
import { Select } from '../pickers';
import { ShapePicker, AvatarCropDialog } from '../AvatarCropDialog';
import { TextField } from '../ui/TextField';
import { Textarea } from '../ui/textarea';
import { Input } from '../ui/input';
import { MyBadgesSettings, BadgesShownSetting } from '../badges';
import { defaultAccentColors } from '../appearance';
import { AccessibilitySettings } from '../chatLook';
import { CustomEmojiSettings } from '../customEmoji';
import { NotificationSettings } from '../NotificationSettings';
import { NotifyPermission } from '../NotifyPermission';
import { PrivacySettings } from '../PrivacySettings';
import { BirthdaySettings } from '../people';
import { HiddenChatsSettings } from '../HiddenChats';
import { EncryptionSettings } from '../E2eeScreens';
import { AccountSecurity, SignedInDevices } from '../AccountSecurity';
import { DeleteAccount } from '../DeleteAccount';
import { TwoStepSettings, twoStepQuery } from '../TwoStep';
import { DownloadMyData } from '../DownloadMyData';
import { MediaSettings } from '../MediaSettings';
import { DesktopSettings, UpdateSettings } from '../DesktopSettings';
import { GamesSettings } from '../games';
import { GetDesktopApp, AppUpdatesOwner } from '../appUpdates';
import { HelpSettings, openReportProblem, ProblemReports } from '../problemReport';
import { LegalSettings } from '../legal';
import { OPEN_TOUR_EVENT } from '../AppWelcome';
import { SHORTCUT_HELP_EVENT } from '../shortcutHelp';
import { OwnerSettings } from '../OwnerPage';
import { ChatReportsPanel } from '../ServerModeration';
import { DatabaseBackupsOwner } from '../dbBackups';
import { DEVICE, onThisDevice } from '../device';
import { knownPeople, useFriendIds } from '../knownPeople';

const iceStorageKey = (userId: string) => `nexus-ice-servers:${userId}`;

function validateIceServers(raw: string): RTCIceServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('ICE servers must be valid JSON.');
  }
  if (!Array.isArray(parsed) || parsed.length > 16)
    throw new Error('ICE servers must be a JSON array with no more than 16 entries.');
  return parsed.map((entry, index) => {
    const number = index + 1;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error(`ICE server ${number} must be an object.`);
    const server = entry as Record<string, unknown>;
    const urls = typeof server.urls === 'string' ? [server.urls] : server.urls;
    if (!Array.isArray(urls) || !urls.length || urls.length > 8)
      throw new Error(`ICE server ${number} needs one to eight URLs.`);
    if (urls.some((url) => typeof url !== 'string' || !/^(stun|stuns|turn|turns):\S+$/i.test(url)))
      throw new Error(`ICE server ${number} has an invalid STUN or TURN URL.`);
    if (server.username !== undefined && typeof server.username !== 'string')
      throw new Error(`ICE server ${number} username must be text.`);
    if (server.credential !== undefined && typeof server.credential !== 'string')
      throw new Error(`ICE server ${number} credential must be text.`);
    if (server.credentialType !== undefined && server.credentialType !== 'password')
      throw new Error(`ICE server ${number} supports password credentials only.`);
    return entry as RTCIceServer;
  });
}

// A playful prompt for the activity field that changes once a day.
const ACTIVITY_PROMPTS = [
  'What snack are you eating right now?',
  'Which game are you losing at today?',
  'What song is stuck in your head?',
  'If your day was a weather report, what would it say?',
  'What are you pretending to be busy with?',
  "What's the last thing that made you laugh?",
  'Pizza or tacos tonight?',
  'What are you hyped for this week?',
  "What's your current side quest?",
  'Rate your day out of 10. Go.',
  'What would your villain origin story be today?',
  'Currently powered by… coffee, tea, or chaos?',
  "What's on your screen besides Orbit?",
  'Which fictional world would you move to?',
];

function activityPrompt(now = new Date()) {
  const day = Math.floor(
    (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(now.getFullYear(), 0, 0)) /
      86_400_000,
  );
  return ACTIVITY_PROMPTS[day % ACTIVITY_PROMPTS.length];
}

// 0.66.1 (settings redesign): groups are the home screen's topics (SETTINGS_TOPICS in settingsHome.tsx).
export const SETTINGS_SECTIONS: Record<string, { label: string; group: string; icon: typeof UserRound }> = {
  Profile: { label: 'Profile', group: 'Account', icon: UserRound },
  // 0.65 (Day 1)
  Badges: { label: 'Badges', group: 'Account', icon: Award },
  'Account security': { label: 'Account security', group: 'Account', icon: ShieldCheck },
  // Day 2 #7
  'Signed-in devices': { label: 'Devices', group: 'Account', icon: MonitorSmartphone },
  // 0.81 (release)
  'Two-step sign-in': { label: 'Two-step sign-in', group: 'Account', icon: Smartphone },
  'Download my data': { label: 'Download my data', group: 'Account', icon: FileDown },
  // 0.81 (Day 1, gap day)
  'Delete my account': { label: 'Delete account', group: 'Account', icon: Trash2 },
  [onThisDevice('Accounts on this PC')]: {
    label: onThisDevice('Accounts on this PC'),
    group: 'Account',
    icon: Users,
  },
  'Accounts on this phone': { label: 'Accounts on this phone', group: 'Account', icon: Users },
  Appearance: { label: 'Appearance', group: 'Look & feel', icon: Palette },
  'Emoji and stickers': { label: 'Emoji & stickers', group: 'Look & feel', icon: Smile },
  'Notification sounds': { label: 'Sounds & notifications', group: 'Notifications', icon: Bell },
  'Sounds for friends': { label: 'Sounds for friends', group: 'Notifications', icon: Bell },
  'Focus and quiet hours': { label: 'Focus & quiet hours', group: 'Notifications', icon: Moon },
  Privacy: { label: 'Privacy', group: 'Privacy & safety', icon: Shield },
  'Hidden chats': { label: 'Hidden chats', group: 'Privacy & safety', icon: LockIcon },
  // 0.68 (Day 1)
  Encryption: { label: 'Encryption', group: 'Privacy & safety', icon: KeyRound },
  'Microphone, camera, and speakers': { label: 'Voice & video', group: 'Voice & video', icon: Mic },
  'Push-to-talk and shortcuts': { label: 'Shortcuts', group: 'Voice & video', icon: Keyboard },
  'Screen sharing': { label: 'Screen sharing', group: 'Voice & video', icon: MonitorUp },
  'Call network settings': { label: 'Call network', group: 'Voice & video', icon: Globe },
  'Desktop behavior': { label: 'Desktop app', group: 'This PC', icon: Laptop },
  'Games on your profile': { label: 'Games', group: 'This PC', icon: Gamepad2 },
  'Application updates': { label: 'Updates', group: 'This PC', icon: RefreshCw },
  'Get the desktop app': { label: 'Get the desktop app', group: 'This PC', icon: ArrowDownToLine },
  Connection: { label: 'Connection', group: 'This PC', icon: Radar },
  'Sending messages': { label: 'Sending messages', group: 'This PC', icon: Send },
  [onThisDevice('Storage on this PC')]: { label: 'Storage', group: 'This PC', icon: HardDrive },
  // 0.57.6 (Day 2 #1)
  Help: { label: 'Report a problem', group: 'Help', icon: LifeBuoy },
  // Day 2 #6: only for whoever runs the server.
  'Server health': { label: 'Health', group: 'Server owner', icon: Activity },
  Accounts: { label: 'Accounts', group: 'Server owner', icon: Users },
  'Sign-up': { label: 'Sign-up', group: 'Server owner', icon: UserPlus },
  'Problem reports': { label: 'Problem reports', group: 'Server owner', icon: Bug },
  'Reports from everyone': { label: 'Reports from everyone', group: 'Help', icon: Bug },
  // 0.82 (legal): the documents (Help), and who runs the server and how to reach them (Server owner).
  Legal: { label: 'Legal', group: 'Help', icon: Scale },
  'Legal details': { label: 'Legal details', group: 'Server owner', icon: Scale },
  'Reported chat messages': { label: 'Chat reports', group: 'Server owner', icon: Flag },
  'Database backups': { label: 'Backups', group: 'Server owner', icon: DatabaseBackup },
  'App updates': { label: 'App updates', group: 'Server owner', icon: ArrowDownToLine },
  'Publish an update': { label: 'Publish an update', group: 'Help', icon: ArrowDownToLine },
};

/** 0.59 (#28): Settings → Sending messages — send what you wrote offline once you're back, or not. */
function SendQueueSetting({ userId }: { userId: string }) {
  const [saved, setSaved] = useState(() => sendWhenBackOnline(userId));
  const [on, setOn] = useState(saved);
  const { drafting } = useSettingsSection('send-queue', {
    dirty: on !== saved,
    save: () => {
      setSendWhenBackOnline(userId, on);
      setSaved(on);
    },
    discard: () => setOn(saved),
  });
  return (
    <>
      <h3>Sending messages</h3>
      <label className="private-channel-choice">
        <input
          type="checkbox"
          checked={on}
          onChange={(event) => {
            setOn(event.target.checked);
            if (!drafting) {
              setSendWhenBackOnline(userId, event.target.checked);
              setSaved(event.target.checked);
            }
          }}
        />
        <span>
          Send messages when I’m back online
          <small>
            Messages you write while Orbit can’t reach the server wait on this {DEVICE} and go out by
            themselves when the connection is back. Off: they’re marked “not sent” straight away, and you
            press Retry.
          </small>
        </span>
      </label>
    </>
  );
}

/** Section menu for user (or server) settings: lists the headings in the pane and tracks the one in view. */
export function SettingsNav({
  body,
  known = SETTINGS_SECTIONS,
  firstTitle = 'Profile',
}: {
  body: RefObject<HTMLDivElement | null>;
  known?: typeof SETTINGS_SECTIONS;
  /** The section the pane starts with (it has no heading of its own). */
  firstTitle?: string;
}) {
  const sections = useSettingsSections(body, known, firstTitle);
  const [current, setCurrent] = useState(0);
  // "Voice settings…" in the call menus opens settings at one heading.
  const focus = useUI((state) => state.settingsFocus);
  useEffect(() => {
    const pane = body.current;
    if (!focus || !pane || !sections.length) return;
    const target = sections.find((section) => section.element.textContent?.trim() === focus);
    if (!target) return;
    jumpToSettingsSection(pane, target.element);
    useUI.setState({ settingsFocus: null });
  }, [body, focus, sections]);
  useEffect(() => {
    const pane = body.current;
    if (!pane || !sections.length) return;
    const track = () => {
      let index = 0;
      sections.forEach((section, position) => {
        if (position && settingsSectionOffset(section.element, pane) <= pane.scrollTop + 90) index = position;
      });
      if (pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 4)
        index = sections.length - 1;
      setCurrent(index);
    };
    track();
    pane.addEventListener('scroll', track, { passive: true });
    return () => pane.removeEventListener('scroll', track);
  }, [body, sections]);
  return (
    <nav className="settings-nav" aria-label="Settings sections">
      {sections.map((section, index) => {
        const Icon = section.icon;
        return (
          <Fragment key={section.label}>
            {section.group !== sections[index - 1]?.group && <small>{t(section.group)}</small>}
            <button
              type="button"
              aria-current={index === current ? 'true' : undefined}
              onClick={() => {
                const pane = body.current;
                if (!pane) return;
                // Scroll only the settings pane; scrollIntoView would also move outer containers.
                pane.scrollTo({ top: index === 0 ? 0 : settingsSectionOffset(section.element, pane) - 18 });
                section.element.removeAttribute('data-jump');
                void section.element.offsetWidth;
                section.element.setAttribute('data-jump', '');
              }}
            >
              {index === current && (
                <motion.span layoutId="settings-nav-pill" className="settings-nav-pill" />
              )}
              <Icon size={16} aria-hidden="true" />
              {t(section.label)}
            </button>
          </Fragment>
        );
      })}
    </nav>
  );
}

export function SettingsDialog({
  data,
  onChanged,
  notify,
  onSwitchAccount,
  onDevicesChanged,
}: {
  data: Bootstrap;
  onChanged: () => Promise<unknown> | void;
  notify: (text: string) => void;
  onSwitchAccount: () => void;
  onDevicesChanged?: () => void;
}) {
  const open = useUI((s) => s.settingsOpen),
    setOpen = useUI((s) => s.setSettingsOpen);
  const queryClient = useQueryClient();
  const ownThemeOn = !!useCustomTheme(data.me.id)?.enabled;
  const accounts = useAccounts(data.me);
  const friendIds = useFriendIds();
  const [displayName, setDisplayName] = useState(data.me.displayName),
    [bio, setBio] = useState(data.me.bio),
    [pronouns, setPronouns] = useState(data.me.pronouns ?? ''),
    [status, setStatus] = useState(data.me.status);
  const pronounsOn = !!data.features?.includes('profile-extras');
  // 0.81 (release): "Two-step sign-in on" in the Account card's summary (the same query as its section).
  const twoStepSupported = !!data.features?.includes('two-step');
  const twoStepOn = useQuery({ ...twoStepQuery(data.me.id), enabled: open && twoStepSupported }).data?.on;
  const [activityText, setActivityText] = useState(data.me.activityText);
  const [activityExpiryChoice, setActivityExpiryChoice] = useState<
    'keep' | 'none' | 'hour' | 'day' | 'week' | 'month'
  >('keep');
  const [theme, setTheme] = useState(data.settings.theme),
    [accentColor, setAccentColor] = useState<string | null>(data.settings.accentColor ?? null),
    [reduceMotion, setReduceMotion] = useState(data.settings.reduceMotion),
    [notifications, setNotifications] = useState(data.settings.notifications);
  const [ice, setIce] = useState(localStorage.getItem(iceStorageKey(data.me.id)) ?? '[]');
  const [savedIce, setSavedIce] = useState(ice);
  const [saving, setSaving] = useState(false);
  const [cacheLimit, setCacheLimit] = useState(String(getCachedAttachmentLimitMiB(data.me.id)));
  const [cacheUsage, setCacheUsage] = useState<{ bytes: number; entries: number } | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheMessage, setCacheMessage] = useState('');
  const [profileUploadBusy, setProfileUploadBusy] = useState(false);
  // 0.40: a new profile picture is cropped (and its shape picked) before it uploads.
  const [cropFile, setCropFile] = useState<File | null>(null);
  // Session-1 fix (#20): a new banner is cropped too.
  const [bannerCropFile, setBannerCropFile] = useState<File | null>(null);
  const shapesSupported = !!data.features?.includes('avatar-shape');
  // 0.66 (old plan #16): a temporary picture — how long it shows (null = a normal picture change).
  const temporaryAvatars = !!data.features?.includes('temporary-avatars');
  const [avatarFor, setAvatarFor] = useState<number | null>(null);
  const [temporaryLength, setTemporaryLength] = useState(String(86_400_000));
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 0.66.1 (settings redesign): a home screen, then one topic at a time (null = the home screen).
  const [topic, setTopic] = useState<string | null>(null);
  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const paneRef = useCallback((element: HTMLDivElement | null) => {
    bodyRef.current = element;
    setPane(element);
  }, []);
  const sections = useSettingsSections(bodyRef, SETTINGS_SECTIONS, 'Profile', pane);
  const openTopicSection = useSettingsTopic(bodyRef, sections, topic, setTopic);
  // Look & feel (concept E): a sample chat, ready-made styles, and a Simple / Everything switch.
  const [lookMode, setLookMode] = useLookMode();
  const [lookFilter, setLookFilter] = useState('');
  const look = useLook(data.me.id, theme, setTheme, reduceMotion, setReduceMotion);
  const lookOpen = topic === LOOK_TOPIC;
  const lookBadges = !!data.features?.includes('badges');
  useLookFilter(bodyRef, lookOpen && lookMode === 'all', lookFilter);
  // A search result, a section chip or "open Settings at…" needs the section itself on screen.
  const openSection = (section: Parameters<typeof openTopicSection>[0]) => {
    if (section.group === LOOK_TOPIC) setLookMode('all', false);
    openTopicSection(section);
  };
  const settingsFocus = useUI((s) => s.settingsFocus);
  useEffect(() => {
    if (settingsFocus) setLookMode('all', false);
  }, [settingsFocus, setLookMode]);
  useEffect(() => {
    if (!open) setTopic(null);
  }, [open]);
  // The home screen's cards show what's set now; push-to-talk is a quick switch that saves at once.
  const media = useMediaPreferences(data.me.id);
  const focusPrefs = useFocus(data.me.id);
  // Changed somewhere else while Settings is open (another device, a status that ends by itself): follow it,
  // unless you're changing that same thing here — otherwise saving as you go would put the old value back.
  const seen = useRef({ me: data.me, settings: data.settings });
  useEffect(() => {
    const before = seen.current;
    seen.current = { me: data.me, settings: data.settings };
    const follow =
      <T,>(was: T, now: T) =>
      (draft: T) =>
        draft === was ? now : draft;
    setDisplayName(follow(before.me.displayName, data.me.displayName));
    setBio(follow(before.me.bio, data.me.bio));
    setPronouns(follow(before.me.pronouns ?? '', data.me.pronouns ?? ''));
    setStatus(follow(before.me.status, data.me.status));
    setTheme(follow(before.settings.theme, data.settings.theme));
    setAccentColor(follow(before.settings.accentColor ?? null, data.settings.accentColor ?? null));
    setReduceMotion(follow(before.settings.reduceMotion, data.settings.reduceMotion));
    setNotifications(follow(before.settings.notifications, data.settings.notifications));
  }, [data.me, data.settings]);
  // 0.53 (#49): every setting waits for "Save changes" — sections (sounds, privacy, calls, desktop)
  // register their drafts here; the picture shape and the cache limit are drafts too.
  const drafts = useSettingsDraftHost();
  // 0.67.2: the home screen's quick settings are the switches you picked (right-click one, four at most).
  const quick = useQuickSettings(data.me.id);
  const quickFull = `Quick settings holds ${QUICK_MAX}. Right-click one on the Settings home screen to remove it first.`;
  const quickAdded = 'Added to quick settings — it’s on the Settings home screen';
  // A switch dragged onto "Drop here for quick settings" in a topic's bar.
  const dropQuick = (label: string) => {
    const result = quick.add(label);
    notify(
      result === 'added' ? quickAdded : result === 'there' ? 'It’s already in quick settings' : quickFull,
    );
  };
  const quickMenu = (event: React.MouseEvent, label: string) => {
    const picked = quick.list.includes(label);
    openContextMenu(event, [
      {
        label: picked ? 'Remove from quick settings' : 'Add to quick settings',
        icon: picked ? <PinOff size={16} /> : <Pin size={16} />,
        hint: picked ? undefined : `${quick.list.length} / ${QUICK_MAX}`,
        onSelect: () =>
          notify(quick.toggle(label) ? (picked ? 'Removed from quick settings' : quickAdded) : quickFull),
      },
    ]);
  };
  // 0.53 (#46): a new username, once every 7 days (the host keeps the date).
  const usernameChanges = !!data.features?.includes('username-change');
  const lastUsernameChange = data.settings.usernameChangedAt ?? null;
  const nextUsernameChange =
    lastUsernameChange && lastUsernameChange + 7 * 24 * 60 * 60_000 > Date.now()
      ? lastUsernameChange + 7 * 24 * 60 * 60_000
      : null;
  async function changeUsername() {
    const next = await promptText({
      title: 'Change your username',
      label: 'NEW USERNAME',
      initial: data.me.username,
      maxLength: 24,
      confirmLabel: 'Change username',
      note: 'You can only change your username once every 7 days. After that you sign in with the new one.',
    });
    const username = next?.trim();
    if (!username || username === data.me.username) return;
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      notify('Use 3 to 24 letters, numbers or _.');
      return;
    }
    try {
      await api('/me/username', { method: 'PUT', body: JSON.stringify({ username }) });
      await onChanged();
      notify(`Your username is now @${username}. Sign in with it from now on.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change your username');
    }
  }
  const savedShape = data.me.avatarShape ?? 'rounded';
  const [shapeDraft, setShapeDraft] = useState<AvatarShape | null>(null);
  const [savedCacheLimit, setSavedCacheLimit] = useState(() =>
    String(getCachedAttachmentLimitMiB(data.me.id)),
  );
  const discard = () => {
    drafts.discardAll();
    setShapeDraft(null);
    setCacheLimit(savedCacheLimit);
    setCacheMessage('');
    setDisplayName(data.me.displayName);
    setBio(data.me.bio);
    setPronouns(data.me.pronouns ?? '');
    setStatus(data.me.status);
    setActivityText(data.me.activityText);
    setActivityExpiryChoice('keep');
    setTheme(data.settings.theme);
    setAccentColor(data.settings.accentColor ?? null);
    setReduceMotion(data.settings.reduceMotion);
    setNotifications(data.settings.notifications);
    setIce(savedIce);
  };
  const discardRef = useRef(discard);
  discardRef.current = discard;
  useEffect(() => {
    if (open) return;
    discardRef.current();
  }, [
    open,
    data.me.displayName,
    data.me.bio,
    data.me.pronouns,
    data.me.status,
    data.me.activityText,
    data.settings,
  ]);
  // 0.40: Save (and Discard) only show once something changed; saving keeps Settings open.
  const dirty =
    displayName.trim() !== data.me.displayName ||
    bio !== data.me.bio ||
    pronouns.trim() !== (data.me.pronouns ?? '') ||
    status !== data.me.status ||
    activityText.trim() !== data.me.activityText ||
    activityExpiryChoice !== 'keep' ||
    theme !== data.settings.theme ||
    accentColor !== (data.settings.accentColor ?? null) ||
    reduceMotion !== data.settings.reduceMotion ||
    notifications !== data.settings.notifications ||
    ice !== savedIce ||
    (shapeDraft !== null && shapeDraft !== savedShape) ||
    cacheLimit !== savedCacheLimit ||
    drafts.dirty;
  // 0.66.1 (settings redesign): changes save by themselves a moment after you make them (a text field waits
  // until you stop typing). Until then Undo takes them back; a refusal stays on screen with Retry, and isn't
  // tried again until something changes.
  const draftKey = JSON.stringify([
    displayName,
    bio,
    pronouns,
    status,
    activityText,
    activityExpiryChoice,
    theme,
    accentColor,
    reduceMotion,
    notifications,
    ice,
    shapeDraft,
    cacheLimit,
    drafts.dirty,
  ]);
  const autosaver = useAutosave({
    open,
    dirty,
    saving,
    draftKey,
    save,
    discard,
    close: () => setOpen(false),
  });
  const changeOpen = (value: boolean) => {
    // Closing saves what's left first; Settings stays open if that fails, to show why.
    if (!value && (dirty || saving)) autosaver.close();
    else setOpen(value);
  };
  useEffect(() => {
    if (!open) return;
    let active = true;
    setCacheLimit(String(getCachedAttachmentLimitMiB(data.me.id)));
    setSavedCacheLimit(String(getCachedAttachmentLimitMiB(data.me.id)));
    setCacheUsage(null);
    setCacheMessage('');
    void getCachedAttachmentUsage(data.me.id).then(
      (usage) => {
        if (active) setCacheUsage(usage);
      },
      () => {
        if (active) setCacheMessage('Could not read the cache on this device.');
      },
    );
    return () => {
      active = false;
    };
  }, [open, data.me.id]);
  // 0.55: Clear cache — acts at once (not a draft setting): saved pictures/videos are fetched again when needed.
  async function clearCache() {
    setCacheBusy(true);
    setCacheMessage('');
    try {
      const before = cacheUsage?.bytes ?? 0;
      await clearCachedAttachments(data.me.id);
      setCacheUsage(await getCachedAttachmentUsage(data.me.id));
      setCacheMessage(
        `Cache cleared${before ? ` (${(before / (1024 * 1024)).toFixed(1)} MiB freed)` : ''}. Pictures and videos download again when you open them.`,
      );
    } catch (error) {
      setCacheMessage(error instanceof Error ? error.message : 'Could not clear the cache.');
    } finally {
      setCacheBusy(false);
    }
  }
  async function applyCacheLimit() {
    const invalid = `Enter a whole number from 0 to ${MAX_CACHED_ATTACHMENT_LIMIT_MIB} MiB for the file cache.`;
    if (!/^(0|[1-9][0-9]*)$/.test(cacheLimit) || Number(cacheLimit) > MAX_CACHED_ATTACHMENT_LIMIT_MIB) {
      setCacheMessage(invalid);
      throw new Error(invalid);
    }
    const value = Number(cacheLimit);
    setCacheBusy(true);
    setCacheMessage('');
    try {
      await setCachedAttachmentLimitMiB(data.me.id, value);
      setSavedCacheLimit(String(value));
      setCacheUsage(await getCachedAttachmentUsage(data.me.id));
      setCacheMessage(value === 0 ? 'Downloaded file cache cleared and disabled.' : 'Cache limit applied.');
    } catch (error) {
      setCacheMessage(error instanceof Error ? error.message : 'Could not apply cache limit.');
      throw error;
    } finally {
      setCacheBusy(false);
    }
  }
  /** Saves every change; resolves with what went wrong (null = saved). */
  async function save(): Promise<string | null> {
    setSaving(true);
    try {
      const iceServers = validateIceServers(ice);
      const profile: Record<string, unknown> = { displayName: displayName.trim(), bio, status };
      if (pronounsOn) profile.pronouns = pronouns.trim();
      if (shapesSupported && shapeDraft !== null && shapeDraft !== savedShape)
        profile.avatarShape = shapeDraft;
      const trimmedActivity = activityText.trim();
      if (trimmedActivity !== data.me.activityText || activityExpiryChoice !== 'keep') {
        const durations = {
          hour: 60 * 60 * 1000,
          day: 24 * 60 * 60 * 1000,
          week: 7 * 24 * 60 * 60 * 1000,
          month: 30 * 24 * 60 * 60 * 1000,
        };
        profile.activityText = trimmedActivity;
        profile.activityExpiresAt = !trimmedActivity
          ? null
          : activityExpiryChoice === 'keep'
            ? data.me.activityExpiresAt && data.me.activityExpiresAt > Date.now()
              ? data.me.activityExpiresAt
              : null
            : activityExpiryChoice === 'none'
              ? null
              : Date.now() + durations[activityExpiryChoice];
      }
      // Session-1 fix (#7, #12): only what changed goes to the host, all at once, and the new values show
      // straight away (the save bar goes); a refusal brings the old values back and the bar with them.
      const profileChanged =
        displayName.trim() !== data.me.displayName ||
        bio !== data.me.bio ||
        pronouns.trim() !== (data.me.pronouns ?? '') ||
        status !== data.me.status ||
        'avatarShape' in profile ||
        'activityText' in profile;
      const settingsPatch = { theme, accentColor, reduceMotion, notifications };
      const settingsChanged =
        theme !== data.settings.theme ||
        accentColor !== (data.settings.accentColor ?? null) ||
        reduceMotion !== data.settings.reduceMotion ||
        notifications !== data.settings.notifications;
      if (cacheLimit !== savedCacheLimit) await applyCacheLimit();
      const before = queryClient.getQueryData<Bootstrap>(['bootstrap']);
      queryClient.setQueryData<Bootstrap>(
        ['bootstrap'],
        (current) =>
          current && {
            ...current,
            me: profileChanged ? { ...current.me, ...(profile as Partial<User>) } : current.me,
            settings: settingsChanged ? { ...current.settings, ...settingsPatch } : current.settings,
          },
      );
      const expiryChoice = activityExpiryChoice;
      setShapeDraft(null);
      setActivityExpiryChoice('keep');
      try {
        await Promise.all([
          profileChanged ? patch('/me', profile) : null,
          settingsChanged ? patch('/settings', settingsPatch) : null,
          drafts.saveAll(),
        ]);
      } catch (error) {
        if (before) queryClient.setQueryData(['bootstrap'], before);
        if (profile.avatarShape) setShapeDraft(profile.avatarShape as AvatarShape);
        setActivityExpiryChoice(expiryChoice);
        throw error;
      } finally {
        void onChanged();
      }
      const savedServers = JSON.stringify(iceServers);
      localStorage.setItem(iceStorageKey(data.me.id), savedServers);
      setIce(savedServers);
      setSavedIce(savedServers);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Could not save settings';
    } finally {
      setSaving(false);
    }
  }
  async function uploadProfileImage(
    kind: 'avatar' | 'banner',
    file: File,
    shape?: AvatarShape,
    temporaryFor?: number | null,
  ) {
    if (profileUploadBusy) return;
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) {
      notify('Choose a PNG, JPEG, GIF, or WebP image.');
      return;
    }
    if (file.size > MAX_PROFILE_IMAGE_BYTES) {
      notify('Profile images must be 25 MiB or smaller.');
      return;
    }
    setProfileUploadBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const result = await api<{ id: string }>('/uploads', { method: 'POST', body: form });
      await patch('/me', {
        [kind === 'avatar' ? 'avatarId' : 'bannerId']: result.id,
        ...(kind === 'avatar' && shape && shapesSupported ? { avatarShape: shape } : {}),
        ...(kind === 'avatar' && temporaryFor ? { avatarFor: temporaryFor } : {}),
      });
      onChanged();
      notify(
        kind === 'banner' ? 'Banner updated' : temporaryFor ? 'Temporary picture set' : 'Avatar updated',
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : `Could not upload ${kind}`);
    } finally {
      setProfileUploadBusy(false);
    }
  }
  async function endTemporaryAvatar() {
    if (profileUploadBusy) return;
    setProfileUploadBusy(true);
    try {
      await patch('/me', { endTemporaryAvatar: true });
      onChanged();
      notify('Your normal picture is back');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not bring your picture back');
    } finally {
      setProfileUploadBusy(false);
    }
  }
  async function removeBanner() {
    if (profileUploadBusy) return;
    setProfileUploadBusy(true);
    try {
      await patch('/me', { bannerId: null });
      onChanged();
      notify('Banner removed');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not remove banner');
    } finally {
      setProfileUploadBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={changeOpen}
      title={t('Settings')}
      className="user-settings-dialog settings-topics"
    >
      <SettingsDraftProvider host={drafts.host}>
        {topic && (
          <SettingsTopicBar
            body={bodyRef}
            topic={topic}
            sections={lookOpen && lookMode === 'simple' ? [] : sections}
            onBack={() => setTopic(null)}
            onOpen={openSection}
            extra={lookOpen && <LookModeSwitch mode={lookMode} onChange={setLookMode} />}
            quickCount={quick.list.length}
            onQuickDrop={dropQuick}
          />
        )}
        <div
          className="settings-body"
          ref={paneRef}
          data-home={topic === null || undefined}
          data-look={lookOpen ? lookMode : undefined}
          onContextMenu={(event) => {
            const row = switchRowOf(event.target);
            if (row) quickMenu(event, switchLabel(row));
          }}
          // 0.67.2: any switch can be dragged to the bar's "Drop here for quick settings" (made draggable as it's
          // pressed, so no section needs to know).
          onPointerDown={(event) => {
            const row = switchRowOf(event.target);
            if (row) row.draggable = true;
          }}
          onDragStart={(event) => {
            const row = switchRowOf(event.target);
            if (row) startSwitchDrag(event, switchLabel(row));
          }}
          onDragEnd={endSwitchDrag}
        >
          {lookOpen && (
            <>
              <LookPreview
                values={look.values}
                accentColor={accentColor}
                ownTheme={ownThemeOn}
                withBadges={lookBadges}
              />
              {lookMode === 'simple' ? (
                <LookSimple
                  values={look.values}
                  onChange={look.change}
                  onEverything={() => setLookMode('all')}
                  ownTheme={ownThemeOn}
                  withBadges={lookBadges}
                />
              ) : (
                <LookEverythingTop
                  values={look.values}
                  onChange={look.change}
                  filter={lookFilter}
                  onFilter={setLookFilter}
                  withBadges={lookBadges}
                />
              )}
            </>
          )}
          {topic === null && (
            <SettingsHome
              body={bodyRef}
              sections={sections}
              me={data.me}
              onOpen={openSection}
              onTopic={setTopic}
              onChangePicture={() => {
                setAvatarFor(null);
                avatarInput.current?.click();
              }}
              quick={quick.list}
              onQuickMenu={quickMenu}
              onQuickMove={quick.move}
              switches={[
                {
                  label: 'Do not disturb',
                  icon: Moon,
                  checked: status === 'dnd',
                  onChange: (on) =>
                    setStatus(on ? 'dnd' : data.me.status === 'dnd' ? 'online' : data.me.status),
                },
                {
                  label: 'Desktop notifications',
                  icon: Bell,
                  checked: notifications,
                  onChange: (on) => {
                    setNotifications(on);
                    if (on && 'Notification' in window && Notification.permission === 'default')
                      void Notification.requestPermission();
                  },
                },
                { label: 'Reduce motion', icon: Sparkles, checked: reduceMotion, onChange: setReduceMotion },
                ...(TOUCH_ONLY
                  ? []
                  : [
                      {
                        label: 'Push-to-talk',
                        icon: Keyboard,
                        checked: media.pushToTalk,
                        onChange: (on: boolean) => {
                          saveMediaPreferences(data.me.id, {
                            ...readMediaPreferences(data.me.id),
                            pushToTalk: on,
                          });
                          autosaver.saved();
                        },
                      },
                    ]),
              ]}
              now={{
                Account: `@${data.me.username}${twoStepOn ? ` · ${t('Two-step sign-in on')}` : ''}`,
                'Look & feel': `${t(`${data.settings.theme[0].toUpperCase()}${data.settings.theme.slice(1)} theme`)} · ${
                  LANGUAGES.find((language) => language.code === savedLanguage())?.name ?? 'English'
                }`,
                Notifications: [
                  t(data.settings.notifications ? 'Desktop notifications on' : 'Desktop notifications off'),
                  focusActive(focusPrefs) && t('Focus mode on'),
                  !focusActive(focusPrefs) &&
                    focusPrefs.quiet &&
                    inQuietHours(focusPrefs) &&
                    t('Quiet hours now'),
                ]
                  .filter(Boolean)
                  .join(' · '),
                'Privacy & safety': t(
                  data.settings.readReceipts === false ? 'Read receipts off' : 'Read receipts on',
                ),
                'Voice & video': `${TOUCH_ONLY ? '' : `${t(media.pushToTalk ? 'Push-to-talk on' : 'Push-to-talk off')} · `}${t(
                  { strong: 'Strong noise removal', light: 'Light noise removal', off: 'No noise removal' }[
                    media.noiseRemoval
                  ],
                )}`,
                'This PC': cacheUsage
                  ? t('{size} of files kept').replace(
                      '{size}',
                      `${Math.round(cacheUsage.bytes / (1024 * 1024))} MiB`,
                    )
                  : undefined,
              }}
              footer={
                // 0.73: Switch account beside Log out — the PC app keeps every account signed in.
                <div className="settings-footer-actions">
                  {accounts?.active && (
                    <Button
                      className="secondary-button"
                      onClick={(event) => openMenuAt(event.currentTarget, accountMenu(accounts))}
                    >
                      <Users size={16} /> {t('Switch account')}
                    </Button>
                  )}
                  <Button className="danger-button" onClick={onSwitchAccount}>
                    <LogOut size={16} /> {t('Log out')}
                  </Button>
                </div>
              }
            />
          )}
          <div className="settings-banner">
            {data.me.bannerUrl ? (
              <img src={data.me.bannerUrl} alt="Your profile banner" />
            ) : (
              <span>No banner yet</span>
            )}
          </div>
          <div className="settings-banner-actions">
            <input
              ref={bannerInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                // Animated GIFs keep moving, so they skip cropping (like profile pictures).
                if (file.type === 'image/gif') void uploadProfileImage('banner', file);
                else setBannerCropFile(file);
              }}
            />
            <Button type="button" disabled={profileUploadBusy} onClick={() => bannerInput.current?.click()}>
              {data.me.bannerUrl ? 'Change banner' : 'Add banner'}
            </Button>
            {data.me.bannerUrl && (
              <Button type="button" disabled={profileUploadBusy} onClick={() => void removeBanner()}>
                Remove banner
              </Button>
            )}
          </div>
          <div className="settings-profile">
            <Avatar user={data.me} size="large" />
            <div>
              <strong>{data.me.displayName}</strong>
              <small>@{data.me.username}</small>
              {usernameChanges && (
                <Button
                  type="button"
                  className="upload-link"
                  disabled={!!nextUsernameChange}
                  title={
                    nextUsernameChange
                      ? `You can change it again on ${new Date(nextUsernameChange).toLocaleString()}`
                      : 'You can change your username once every 7 days'
                  }
                  onClick={() => void changeUsername()}
                >
                  Change username
                </Button>
              )}
              <input
                ref={avatarInput}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  // Animated GIFs keep moving, so they skip cropping.
                  if (file.type === 'image/gif')
                    void uploadProfileImage('avatar', file, undefined, avatarFor);
                  else setCropFile(file);
                }}
              />
              <Button
                type="button"
                className="upload-link"
                disabled={profileUploadBusy}
                onClick={() => {
                  setAvatarFor(null);
                  avatarInput.current?.click();
                }}
              >
                Change avatar
              </Button>
            </div>
          </div>
          {temporaryAvatars && (
            <div className="field temporary-avatar">
              <span>TEMPORARY PICTURE</span>
              {data.me.avatarUntil ? (
                <div className="temporary-avatar-row">
                  <small>
                    Your normal picture comes back on{' '}
                    {new Date(data.me.avatarUntil).toLocaleString(undefined, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                    .
                  </small>
                  <Button
                    type="button"
                    className="secondary-button"
                    disabled={profileUploadBusy}
                    onClick={() => void endTemporaryAvatar()}
                  >
                    Bring it back now
                  </Button>
                </div>
              ) : (
                <div className="temporary-avatar-row">
                  <small>Show another picture for a while; your normal one comes back by itself.</small>
                  <Select
                    aria-label="How long the temporary picture shows"
                    value={temporaryLength}
                    onChange={(event) => setTemporaryLength(event.target.value)}
                  >
                    <option value={String(3_600_000)}>1 hour</option>
                    <option value={String(8 * 3_600_000)}>8 hours</option>
                    <option value={String(86_400_000)}>1 day</option>
                    <option value={String(3 * 86_400_000)}>3 days</option>
                    <option value={String(7 * 86_400_000)}>1 week</option>
                    <option value={String(30 * 86_400_000)}>30 days</option>
                  </Select>
                  <Button
                    type="button"
                    className="secondary-button"
                    disabled={profileUploadBusy}
                    onClick={() => {
                      setAvatarFor(Number(temporaryLength));
                      avatarInput.current?.click();
                    }}
                  >
                    Choose picture
                  </Button>
                </div>
              )}
            </div>
          )}
          {usernameChanges && nextUsernameChange && (
            <p className="settings-help">
              You changed your username recently. You can change it again on{' '}
              {new Date(nextUsernameChange).toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short',
              })}
              .
            </p>
          )}
          {/* 0.53 (#24): your user ID — only you see it (give it to whoever runs the host if they need it). */}
          <div className="field user-id-field">
            <span>YOUR USER ID · ONLY YOU CAN SEE THIS</span>
            <div className="user-id-row">
              <code>{data.me.id}</code>
              <Button
                type="button"
                className="secondary-button"
                onClick={() =>
                  void copyText(data.me.id).then((ok) => notify(ok ? 'User ID copied' : 'Could not copy'))
                }
              >
                <Copy size={14} /> Copy
              </Button>
            </div>
          </div>
          {shapesSupported && (
            <div className="field">
              <span>PICTURE SHAPE</span>
              <ShapePicker value={shapeDraft ?? savedShape} onChange={setShapeDraft} />
            </div>
          )}
          <AvatarCropDialog
            file={cropFile}
            shape={shapeDraft ?? savedShape}
            onCancel={() => setCropFile(null)}
            onDone={(cropped, shape) => {
              setCropFile(null);
              void uploadProfileImage('avatar', cropped, shape, avatarFor);
            }}
          />
          <AvatarCropDialog
            banner
            file={bannerCropFile}
            shape={savedShape}
            onCancel={() => setBannerCropFile(null)}
            onDone={(cropped) => {
              setBannerCropFile(null);
              void uploadProfileImage('banner', cropped);
            }}
          />
          <div className="settings-grid">
            <TextField label="DISPLAY NAME" value={displayName} onChange={setDisplayName} />
            <label className="field">
              <span>STATUS</span>
              <Select value={status} onChange={(event) => setStatus(event.target.value as User['status'])}>
                <option value="online">Online</option>
                <option value="idle">Idle</option>
                <option value="dnd">Do not disturb</option>
                <option value="invisible">Invisible</option>
              </Select>
            </label>
          </div>
          {/* 0.81 (Day 1, gap day) */}
          {pronounsOn && (
            <TextField
              label="PRONOUNS"
              value={pronouns}
              onChange={setPronouns}
              maxLength={40}
              placeholder="e.g. she/her, they/them"
            />
          )}
          <label className="field">
            <span>ABOUT ME</span>
            <Textarea rows={3} value={bio} onChange={(event) => setBio(event.target.value)} maxLength={300} />
          </label>
          <label className="field">
            <span>ACTIVITY STATUS</span>
            <Input
              value={activityText}
              onChange={(event) => setActivityText(event.target.value)}
              maxLength={140}
              placeholder={activityPrompt()}
            />
          </label>
          <label className="field">
            <span>ACTIVITY EXPIRES</span>
            <Select
              value={activityExpiryChoice}
              onChange={(event) =>
                setActivityExpiryChoice(
                  event.target.value as 'keep' | 'none' | 'hour' | 'day' | 'week' | 'month',
                )
              }
            >
              <option value="keep">Keep current expiry</option>
              <option value="none">Until I clear it</option>
              <option value="hour">After 1 hour</option>
              <option value="day">After 1 day</option>
              <option value="week">After 7 days</option>
              <option value="month">After 30 days</option>
            </Select>
          </label>
          {data.me.activityExpiresAt && data.me.activityExpiresAt > Date.now() && (
            <p className="settings-help">
              Current activity expires {new Date(data.me.activityExpiresAt).toLocaleString()}.
            </p>
          )}
          {/* 0.65 (Day 1): your titles, and where the badges servers gave you show. */}
          {data.features?.includes('badges') && (
            <MyBadgesSettings data={data} onChanged={() => void onChanged()} />
          )}
          {/* Session-1 fixes (#31, #32, #18): one Appearance section — primary colours first (theme, and the
              accent that makes the gradient, from a set of solid colours) with a preview, then themes, then
              Advanced for your own theme. Sub-headings are h4 so the settings menu lists only "Appearance". */}
          <h3>Appearance</h3>
          <h4 className="appearance-subhead">Primary colours</h4>
          <label className="field">
            <span>THEME</span>
            <Select value={theme} onChange={(event) => setTheme(event.target.value)}>
              <option value="midnight">Midnight</option>
              <option value="aurora">Aurora</option>
              <option value="light">Light</option>
            </Select>
          </label>
          <Swatches
            label="ACCENT & GRADIENT"
            value={accentColor}
            options={ACCENT_SWATCHES}
            gradient
            onChange={(color) => setAccentColor(color)}
            extra={{
              label: 'Theme default',
              selected: accentColor === null,
              onSelect: () => setAccentColor(null),
              color: defaultAccentColors[theme] ?? defaultAccentColors.midnight,
            }}
          />
          <p className="settings-help">
            Colours are adjusted where needed so text stays readable in this theme.
          </p>
          {ownThemeOn && (
            <p className="settings-help" role="status">
              Your own theme is on (under Advanced), so it's used instead of these.
            </p>
          )}
          <ThemePreview
            base={theme === 'aurora' || theme === 'light' ? theme : 'midnight'}
            colors={{
              ...STARTER_COLORS[theme === 'aurora' || theme === 'light' ? theme : 'midnight'],
              accent: accentColor ?? defaultAccentColors[theme] ?? defaultAccentColors.midnight,
            }}
          />
          {open && (
            <CustomThemeSettings
              userId={data.me.id}
              base={theme === 'aurora' || theme === 'light' ? theme : 'midnight'}
              notify={notify}
            />
          )}
          <label className="check-row">
            <input
              type="checkbox"
              checked={reduceMotion}
              onChange={(event) => setReduceMotion(event.target.checked)}
            />{' '}
            Reduce motion
          </label>
          <p className="settings-help">
            Reduces interface transitions. Your system’s reduced-motion preference is also respected.
          </p>
          {/* 0.62 (#13): kept on this PC. */}
          <AccessibilitySettings userId={data.me.id} />
          {/* 0.65 (Day 1): kept on this PC. */}
          {data.features?.includes('badges') && <BadgesShownSetting userId={data.me.id} />}
          {/* 0.59 (#4): your own emoji (stickers live in the message box's picture button). */}
          {open && data.features?.includes('custom-emoji') && (
            <>
              <h3>Emoji and stickers</h3>
              <CustomEmojiSettings notify={notify} />
              <p className="settings-help">
                Stickers: the picture button in the message box → Stickers → add your own (PNG, JPEG or WebP).
              </p>
            </>
          )}
          {open && <NotificationSettings userId={data.me.id} notify={notify} users={data.users} />}
          {/* 0.66.1: moved here from Appearance, so it sits under Notifications. */}
          <label className="check-row">
            <input
              type="checkbox"
              checked={notifications}
              onChange={(event) => {
                setNotifications(event.target.checked);
                if (event.target.checked && 'Notification' in window && Notification.permission === 'default')
                  void Notification.requestPermission();
              }}
            />{' '}
            {TOUCH_ONLY ? 'Notifications' : 'Desktop notifications'}
          </label>
          <NotifyPermission enabled={notifications} />
          {open && data.social && <PrivacySettings data={data} notify={notify} />}
          {open && data.features?.includes('birthdays') && <BirthdaySettings data={data} />}
          {/* 0.59 (#16, #17) */}
          {open && (
            <>
              <h3>Focus and quiet hours</h3>
              <FocusSettings
                userId={data.me.id}
                people={data.users}
                listed={(typed) => knownPeople(data, friendIds, typed)}
              />
            </>
          )}
          {open && data.features?.includes('hidden-pin') && (
            <HiddenChatsSettings data={data} notify={notify} />
          )}
          {open && data.features?.includes('e2ee') && (
            <EncryptionSettings users={data.users} notify={notify} />
          )}
          {open && <AccountSecurity key={`security:${data.me.id}`} userId={data.me.id} />}
          {/* 0.81 (release) */}
          {open && twoStepSupported && (
            <TwoStepSettings key={`two-step:${data.me.id}`} userId={data.me.id} username={data.me.username} />
          )}
          {open && <SignedInDevices key={`devices:${data.me.id}`} userId={data.me.id} />}
          {open && data.features?.includes('data-export') && (
            <DownloadMyData key={`data:${data.me.id}`} userId={data.me.id} username={data.me.username} />
          )}
          {/* 0.81 (Day 1, gap day) */}
          {open && data.features?.includes('delete-account') && (
            <DeleteAccount data={data} onDeleted={onSwitchAccount} />
          )}
          {open && (
            <MediaSettings
              key={data.me.id}
              userId={data.me.id}
              notify={notify}
              onDevicesChanged={onDevicesChanged}
            />
          )}
          <h3>Call network settings</h3>
          <p className="settings-help">
            ICE servers are optional. Leave [] for LAN calls. For private VPN or NAT relay, enter your
            self-hosted STUN/TURN configuration as a JSON array.
          </p>
          <label className="field">
            <span>ICE SERVERS (JSON)</span>
            <Textarea
              rows={3}
              value={ice}
              onChange={(event) => setIce(event.target.value)}
              spellCheck={false}
            />
          </label>
          {open && window.nexusDesktop?.chooseConnection && (
            <section aria-label="Connection">
              <h3>Connection</h3>
              <p className="settings-help">
                Switch between the Orbit server on this {DEVICE} and another server you trust. Orbit remembers
                your choice. Also on the sign-in screen, the tray icon and {commandKeyName()}+Shift+L.
              </p>
              <Button
                type="button"
                className="secondary-button"
                onClick={() => void window.nexusDesktop?.chooseConnection?.()}
              >
                <Radar size={16} /> Choose connection…
              </Button>
            </section>
          )}
          {open && <AccountsSettings me={data.me} />}
          {open && <DesktopSettings />}
          {open && <GamesSettings meId={data.me.id} supported={!!data.features?.includes('games')} />}
          {open && <UpdateSettings />}
          {open && <GetDesktopApp />}
          {open && <SendQueueSetting userId={data.me.id} />}
          <h3>{onThisDevice('Storage on this PC')}</h3>
          {window.nexusDesktop?.trustedRemoteInterface ? (
            // 0.56: the desktop app keeps opened files in its own cache; the limit below belongs to the browser's
            // background helper, which the app doesn't use.
            <p className="settings-help">
              Orbit keeps pictures, videos and files you have opened on this {DEVICE}, so they show up
              straight away next time. Clear cache removes them; signing out does too. Queued uploads and
              message history are stored separately.
            </p>
          ) : (
            <>
              <p className="settings-help">
                Downloaded attachments are kept for offline viewing up to this limit and 200 files per
                account. Setting 0 clears this account's downloaded file cache. Queued uploads and message
                history are stored separately. Files larger than the cache budget download without being saved
                here; use 512 MiB to retain a {MAX_ATTACHMENT_SIZE_LABEL} attachment offline.
              </p>
              <label className="field">
                <span>DOWNLOADED FILE CACHE (MiB, 0–{MAX_CACHED_ATTACHMENT_LIMIT_MIB})</span>
                <Input
                  type="number"
                  min={0}
                  max={MAX_CACHED_ATTACHMENT_LIMIT_MIB}
                  step={1}
                  value={cacheLimit}
                  disabled={cacheBusy}
                  onChange={(event) => setCacheLimit(event.target.value)}
                />
              </label>
              <p className="settings-help" role="status">
                {cacheUsage
                  ? `${cacheUsage.entries} cached ${cacheUsage.entries === 1 ? 'file' : 'files'} · ${(cacheUsage.bytes / (1024 * 1024)).toFixed(1)} MiB used`
                  : cacheMessage
                    ? 'Cache usage unavailable.'
                    : 'Reading cached files…'}
              </p>
            </>
          )}
          <div className="settings-actions">
            <Button className="secondary-button" disabled={cacheBusy} onClick={() => void clearCache()}>
              <Trash2 size={16} /> Clear cache
            </Button>
          </div>
          {cacheMessage && (
            <p className="settings-help" role="alert">
              {cacheMessage}
            </p>
          )}
          {open && (
            <HelpSettings
              onReport={() => {
                changeOpen(false);
                void openReportProblem();
              }}
              onTour={() => {
                changeOpen(false);
                window.dispatchEvent(new CustomEvent(OPEN_TOUR_EVENT));
              }}
              onShortcuts={() => {
                changeOpen(false);
                window.dispatchEvent(new CustomEvent(SHORTCUT_HELP_EVENT));
              }}
            />
          )}
          {/* 0.82 (legal): the Terms, Privacy Policy, copyright and abuse, and open-source licenses. */}
          {open && <LegalSettings />}
          {/* 0.67.2: people in a group chat read everyone's problem reports too (under Help; the owner's are below). */}
          {open && !data.owner && data.problemReports && (
            <ProblemReports owner={false} canDelete={!!data.publisher} />
          )}
          {/* 0.67.2: a publisher (the owner made them one) publishes app updates from Help. */}
          {open && !data.owner && data.publisher && data.features?.includes('app-updates') && (
            <AppUpdatesOwner publisher />
          )}
          {/* Day 2 #6: everything for whoever runs the server, in its own group. */}
          {open && data.owner && (
            <>
              <OwnerSettings meId={data.me.id} />
              <ProblemReports owner />
              {data.chatReports !== undefined && <ChatReportsPanel count={data.chatReports} />}
              {data.features?.includes('db-backups') && <DatabaseBackupsOwner />}
              {data.features?.includes('app-updates') && <AppUpdatesOwner />}
            </>
          )}
          <SettingsAutosaveNote state={autosaver.state} onUndo={autosaver.undo} onRetry={autosaver.retry} />
        </div>
      </SettingsDraftProvider>
    </Modal>
  );
}
