// TESTING ONLY. Fills the throwaway test database (EMBEDDED_DB=true) with made-up members and
// activity so every screen has something to show. Never runs against a real database.
import {
  User, Admin, Settings, Swipe, Match, Message, History, Notification, Report, ContactMessage,
  Purchase, Pack, VipPlan, Gift, WithdrawalRequest,
} from './models/index.js';

const ago = (days: number, minutes = 0) => new Date(Date.now() - days * 86400000 - minutes * 60000);
const picture = (seed: string, style = 'avataaars') => `https://api.dicebear.com/9.x/${style}/png?seed=${seed}`;

// name, gender, age, city (lng, lat), bio, interests, gems
const PEOPLE: [string, 'female' | 'male', number, [number, number], string, string[], number][] = [
  ['Aisha', 'female', 26, [72.8777, 19.076], 'Coffee first, conversation second.', ['Coffee', 'Travel'], 640],
  ['Meera', 'female', 29, [72.8311, 18.95], 'Architect who sketches in cafés.', ['Art', 'Design'], 310],
  ['Priya', 'female', 24, [73.8567, 18.5204], 'Weekend trekker and street food fan.', ['Trekking', 'Food'], 120],
  ['Sara', 'female', 31, [72.8656, 19.1136], 'Doctor. I laugh at bad jokes.', ['Music', 'Fitness'], 980],
  ['Ananya', 'female', 27, [77.209, 28.6139], 'Bookshop regular.', ['Books', 'Films'], 75],
  ['Neha', 'female', 25, [77.5946, 12.9716], 'Product designer, amateur baker.', ['Baking', 'Design'], 450],
  ['Kabir', 'male', 30, [72.8777, 19.07], 'I cook better than I text.', ['Food', 'Cricket'], 500],
  ['Arjun', 'male', 28, [72.9781, 19.2183], 'Guitar, long drives, short stories.', ['Music', 'Travel'], 230],
  ['Rohan', 'male', 33, [73.8567, 18.52], 'Startup person who does switch off.', ['Startups', 'Running'], 1500],
  ['Dev', 'male', 26, [72.8365, 19.0596], 'Photographer. Ask me for a portrait.', ['Photography'], 60],
  ['Vikram', 'male', 35, [77.209, 28.61], 'Pilot. Good with time zones.', ['Travel', 'Films'], 800],
  ['Ishaan', 'male', 23, [77.5946, 12.97], 'Final-year student, chess nerd.', ['Chess', 'Gaming'], 40],
];

export async function seedDummyData() {
  if (process.env.EMBEDDED_DB !== 'true' || process.env.DUMMY_DATA === 'false') return;
  if (await User.exists({ id: /^dummy_/ })) return;

  await Settings.updateOne(
    { type: 'admin_settings' },
    {
      // The home page grid shows these members.
      $set: { discoverGridUsers: 'real_no_guest' },
      $setOnInsert: {
        siteName: 'SearchInCity', guestLogin: true, googleLogin: true, phoneLogin: false,
        facebookLogin: false, appleLogin: false, twitterLogin: false,
      },
    },
    { upsert: true },
  );

  const users = PEOPLE.map(([name, gender, age, coordinates, bio, interests, gems], i) => {
    const id = `dummy_${name.toLowerCase()}`;
    const photo = picture(name);
    return {
      id, username: id, name, gender, age, bio, interests, gems,
      email: `${name.toLowerCase()}@dummy.searchincity.com`,
      avatar: photo, photos: [photo], dob: new Date(new Date().getFullYear() - age, i % 12, 10),
      country: 'India', countryCode: 'IN',
      location: { type: 'Point', coordinates }, hasLocation: true, maxDistanceKm: 2000,
      interestedIn: [gender === 'female' ? 'male' : 'female'], profileComplete: true,
      isOnline: i % 3 !== 0, isPhotoVerified: i % 4 === 0, verificationStatus: i % 4 === 0 ? 'approved' : 'none',
      isBanned: name === 'Ishaan', banReason: name === 'Ishaan' ? 'Test example: spam messages' : undefined,
      vipExpiry: name === 'Sara' || name === 'Rohan' ? ago(-30) : undefined,
      earnedGems: name === 'Meera' ? 6200 : name === 'Aisha' ? 1800 : 0,
      adminNote: 'Dummy test member',
      createdAt: ago(i % 7, i * 37), lastActive: ago(0, i * 11),
    };
  });
  await User.insertMany(users);
  const u = (name: string) => `dummy_${name.toLowerCase()}`;
  const user = (name: string) => users.find(x => x.id === u(name))!;

  // Likes, matches and their chats
  const matches: [string, string, string[]][] = [
    ['Aisha', 'Kabir', ['Hi! Your cooking claim needs proof.', 'Sunday biryani. Judge for yourself.', 'Deal!']],
    ['Sara', 'Arjun', ['Which song do you play first?', 'Something old. You pick the next one.']],
    ['Neha', 'Rohan', ['Do you really switch off?', 'Phone stays in the car. Promise.']],
    ['Meera', 'Dev', ['I want that portrait.', 'Golden hour at Marine Drive?']],
  ];
  for (const [i, [a, b, texts]] of matches.entries()) {
    await Swipe.insertMany([
      { userId: u(a), targetId: u(b), action: 'like', createdAt: ago(i + 1) },
      { userId: u(b), targetId: u(a), action: i === 1 ? 'superlike' : 'like', createdAt: ago(i + 1) },
    ]);
    await Match.create({
      id: `dummy_match_${i}`, users: [u(a), u(b)].sort(), createdAt: ago(i + 1),
      lastMessage: texts[texts.length - 1], lastMessageAt: ago(i, 30),
    });
    await Message.insertMany(texts.map((text, n) => ({
      id: `dummy_msg_${i}_${n}`, senderId: u(n % 2 ? b : a), receiverId: u(n % 2 ? a : b), text,
      timestamp: ago(i, 60 - n * 10), isRead: n < texts.length - 1,
    })));
  }
  await Swipe.insertMany([['Priya', 'Vikram', 'like'], ['Ananya', 'Kabir', 'like'], ['Dev', 'Priya', 'pass'], ['Vikram', 'Aisha', 'superlike']]
    .map(([a, b, action]) => ({ userId: u(a), targetId: u(b), action, createdAt: ago(0, 90) })));

  await History.insertMany(matches.flatMap(([a, b], i) => [[a, b], [b, a]].map(([me, other], n) => ({
    id: `dummy_call_${i}_${n}`, userId: u(me), partnerId: u(other), partnerName: user(other).name,
    partnerUsername: u(other), partnerAvatar: user(other).avatar, partnerCountry: 'India', partnerAge: user(other).age,
    type: 'video_chat', duration: `0${i + 2}:1${n}`, timestamp: ago(i, 120),
  }))));
  await Notification.insertMany(matches.map(([a, b], i) => ({
    id: `dummy_note_${i}`, userId: u(a), fromUserId: u(b), fromUserName: user(b).name, type: 'match', timestamp: ago(i + 1),
  })));

  // Shop: only fill what an admin has not already created
  if (!(await Pack.countDocuments())) {
    await Pack.insertMany([
      { id: 'dummy_pack_s', name: '100 Diamonds', price: 0.99, gems: 100 },
      { id: 'dummy_pack_m', name: '550 Diamonds', price: 4.99, gems: 550, popular: true },
      { id: 'dummy_pack_l', name: '1200 Diamonds', price: 9.99, gems: 1200 },
    ]);
  }
  if (!(await VipPlan.countDocuments())) {
    await VipPlan.insertMany([
      { id: 'dummy_vip_week', name: 'VIP Week', priceGems: 200, durationDays: 7 },
      { id: 'dummy_vip_month', name: 'VIP Month', priceGems: 600, durationDays: 30, popular: true },
    ]);
  }
  if (!(await Gift.countDocuments())) {
    await Gift.insertMany([['rose', 'Rose', 10], ['cake', 'Cake', 50], ['ring', 'Ring', 500]]
      .map(([key, name, price]) => ({ id: `dummy_gift_${key}`, name, price, imagePath: picture(String(key), 'icons') })));
  }

  const PACKS = [['100 Diamonds', 0.99, 100], ['550 Diamonds', 4.99, 550], ['1200 Diamonds', 9.99, 1200]] as const;
  await Purchase.insertMany(['Sara', 'Rohan', 'Aisha', 'Kabir', 'Vikram', 'Sara', 'Neha'].map((name, i) => {
    const [packName, price, gems] = PACKS[(i + 1) % 3];
    return {
      id: `dummy_buy_${i}`, userId: u(name), username: u(name), packName, price, gems,
      paymentMethod: 'test_data', status: i === 6 ? 'refunded' : 'completed', createdAt: ago(i % 7, 45),
    };
  }));
  await WithdrawalRequest.insertMany([
    { id: 'dummy_wd_1', userId: u('Meera'), userName: 'Meera', amount: 62, gemsDeducted: 6200, paymentMethod: 'upi', paymentDetails: 'meera@example', status: 'pending', timestamp: ago(0, 200) },
    { id: 'dummy_wd_2', userId: u('Aisha'), userName: 'Aisha', amount: 55, gemsDeducted: 5500, paymentMethod: 'paypal', paymentDetails: 'aisha@example.com', status: 'approved', timestamp: ago(4), processedAt: ago(3) },
  ]);
  await Report.insertMany([
    { id: 'dummy_rep_1', reporterId: u('Priya'), reportedUserId: u('Ishaan'), reportedUserName: 'Ishaan', reason: 'Spam', details: 'Sends the same link to everyone.', timestamp: ago(1) },
    { id: 'dummy_rep_2', reporterId: u('Ananya'), reportedUserId: u('Vikram'), reportedUserName: 'Vikram', reason: 'Fake profile', details: 'Photo looks copied.', timestamp: ago(0, 300) },
  ]);
  await ContactMessage.insertMany([
    { id: 'dummy_contact_1', name: 'Test Visitor', email: 'visitor@example.com', message: 'How do I delete my account?', timestamp: ago(1) },
    { id: 'dummy_contact_2', name: 'Another Visitor', email: 'hello@example.com', message: 'Is there an iPhone app?', timestamp: ago(2) },
  ]);
  const admins = await Admin.countDocuments();
  console.warn(`[database] added ${users.length} dummy members and sample activity (${admins} admin account)`);
}
