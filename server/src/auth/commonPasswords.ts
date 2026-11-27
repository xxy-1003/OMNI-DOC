/**
 * Blocklist of common passwords (NR15.23, design 16.3.6). Embedded, no network, no file.
 *
 * Two parts, both lowercase:
 *  - LITERAL_COMMON: whole passwords that appear in public breach lists (about 300).
 *  - BASE_WORDS x SUFFIXES: the usual "word + digits or symbol" habit, expanded once at load.
 * The password is compared in lowercase, so "Password123" and "PASSWORD123" are both caught.
 * Passwords shorter than the 10 character minimum never reach the list, but short entries are
 * kept because the minimum is configurable.
 */

const LITERAL_COMMON: readonly string[] = [
  "password", "password1", "password12", "password123", "password1234", "password12345", "password123456",
  "password1234567", "password!", "password1!", "password@123", "passw0rd", "passw0rd1", "passw0rd123", "p@ssw0rd",
  "p@ssw0rd1", "p@ssword", "p@ssword1", "p@ssword123", "pa55word", "pa55w0rd", "pass1234", "pass12345", "pass123456",
  "passpass", "passpass1", "passwordpassword", "mypassword", "mypassword1", "mypassword123", "newpassword", "newpassword1",
  "123456", "1234567", "12345678", "123456789", "1234567890", "12345678910", "0123456789", "1234567891", "123456789a",
  "12345678a", "1234567a", "a123456789", "a1234567890", "abc123456", "abc1234567", "abcd1234", "abcd12345", "abcd123456",
  "abcdefgh", "abcdefghi", "abcdefghij", "abcdefg123", "abcdefgh1", "abcde12345", "1q2w3e4r", "1q2w3e4r5t", "1q2w3e4r5t6y",
  "1q2w3e", "1qaz2wsx", "1qaz2wsx3edc", "1qazxsw2", "1qaz@wsx", "q1w2e3r4", "q1w2e3r4t5", "q1w2e3r4t5y6", "qazwsxedc",
  "qazwsxedc123", "qweasdzxc", "qweasdzxc123", "zaq12wsx", "zaq1zaq1", "zaq1xsw2", "qwerty", "qwerty1", "qwerty12",
  "qwerty123", "qwerty1234", "qwerty12345", "qwerty123456", "qwertyui", "qwertyuiop", "qwertyuiop1", "qwertyuiop123",
  "qwertyuiopasdfghjkl", "qwertyuiop[]", "qwertyasdfgh", "qwerty!@#", "asdfghjk", "asdfghjkl", "asdfghjkl1", "asdfghjkl123",
  "asdfasdf", "asdfasdf1", "asdf1234", "asdf12345", "asdfgh123", "asdfghjkl;'", "zxcvbnm", "zxcvbnm1", "zxcvbnm123",
  "zxcvbnmasd", "zxcvbnm,./", "zxcv1234", "1234qwer", "1234qwer5678", "12345qwert", "123qweasd", "123qweasdzxc", "123qwe123",
  "qwe123qwe", "qwe12345", "qwe123456", "qweqweqwe", "qwerasdf", "qwer1234", "qwer12345", "iloveyou", "iloveyou1",
  "iloveyou12", "iloveyou123", "iloveyou1234", "iloveyou!", "iloveyou2", "iloveyou69", "iloveyouu", "ilovemyself",
  "ilovegod", "ilovemyfamily", "ilovemymom", "iloveu123", "iloveu1234", "ilove123", "ilovehim", "iloveher", "loveyou123",
  "loveyou1234", "love1234", "love12345", "love123456", "lovelove", "lovelove1", "letmein", "letmein1", "letmein12",
  "letmein123", "letmein1234", "letmein!", "welcome", "welcome1", "welcome12", "welcome123", "welcome1234", "welcome12345",
  "welcome!", "welcome@123", "welcome2", "welcome01", "admin", "admin1", "admin12", "admin123", "admin1234", "admin12345",
  "admin123456", "admin@123", "admin!23", "admin2024", "administrator", "administrator1", "administrator123", "root1234",
  "root12345", "rootroot", "toor1234", "superuser", "superuser1", "changeme", "changeme1", "changeme123", "changeit",
  "changeit1", "default1", "default123", "defaultpassword", "temp1234", "temp12345", "temp123456", "test1234", "test12345",
  "test123456", "testtest", "testtest1", "testing123", "testing1234", "testpass", "testpass123", "guest1234", "guest12345",
  "user1234", "user12345", "username1", "username123", "monkey123", "monkey1234", "dragon123", "dragon1234", "master123",
  "master1234", "shadow123", "shadow1234", "sunshine1", "sunshine123", "princess1", "princess123", "football1",
  "football123", "baseball1", "baseball123", "basketball", "basketball1", "superman1", "superman123", "batman123",
  "starwars1", "starwars123", "trustno1", "trustno123", "trustno1234", "whatever1", "whatever123", "freedom1", "freedom123",
  "michael1", "michael123", "jessica1", "jessica123", "charlie1", "charlie123", "jennifer1", "jennifer123", "hunter123",
  "hunter1234", "ashley123", "thomas123", "daniel123", "summer123", "summer2024", "winter123", "winter2024", "spring2024",
  "autumn2024", "hello123", "hello1234", "hello12345", "helloworld", "helloworld1", "helloworld123", "hello@123",
  "login123", "login1234", "secret123", "secret1234", "secretpassword", "computer1", "computer123", "internet1", "internet123",
  "11111111", "111111111", "1111111111", "11111111111", "22222222", "2222222222", "33333333", "3333333333", "44444444",
  "4444444444", "55555555", "5555555555", "66666666", "6666666666", "77777777", "7777777777", "88888888", "8888888888",
  "99999999", "9999999999", "00000000", "000000000", "0000000000", "12341234", "1234512345", "123123123", "1231231234",
  "123123123123", "123321123321", "1234554321", "123454321", "12345654321", "0987654321", "9876543210", "987654321",
  "98765432", "87654321", "876543210", "1357924680", "1357913579", "2468013579", "1029384756", "1020304050", "1122334455",
  "112233445566", "1234567899", "1212121212", "1313131313", "147258369", "1472583690", "147852369", "159753159753",
  "159357159357", "741852963", "789456123", "7894561230", "963852741", "321654987", "3216549870", "654321654321",
  "aaaaaaaa", "aaaaaaaaaa", "aaaaaaaaaaaa", "abababababab", "abcabcabcabc", "abc123abc123", "bbbbbbbbbb", "cccccccccc",
  "zzzzzzzzzz", "xxxxxxxxxx", "qqqqqqqqqq", "wwwwwwwwww", "asdasdasd", "asdasdasdasd", "asdasd123", "zxczxczxc",
  "qazqazqaz", "wasdwasd", "thequickbrownfox", "thequickbrown", "correcthorsebatterystaple", "trubadour", "bestpassword",
  "passwordispassword", "iamthebest", "iamgroot", "iamadmin", "ihatepasswords", "nopassword", "nopassword1", "pleaseletmein",
  "letmeinplease", "openseame", "opensesame", "opensesame1", "openup123", "knockknock", "access123", "access1234",
  "accessgranted", "accessdenied", "fuckyou123", "fuckyou1234", "fuckoff123", "biteme123", "bigdaddy1", "bigboss123",
  "pokemon123", "pokemon1234", "minecraft1", "minecraft123", "fortnite123", "roblox123", "youtube123", "facebook123",
  "facebook1", "google123", "google1234", "gmail1234", "yahoo1234", "hotmail123", "twitter123", "instagram1", "instagram123",
  "snapchat1", "whatsapp1", "iphone123", "samsung123", "android123", "windows123", "microsoft1", "microsoft123", "apple1234",
  "linux1234", "ubuntu123", "omnidoc123", "omni-doc123", "omnidoc1234", "omnidocument", "document123", "documents1",
];

/** Words people put in front of digits. All lowercase. */
const BASE_WORDS: readonly string[] = [
  "password", "welcome", "letmein", "admin", "qwerty", "football", "baseball", "iloveyou", "dragon", "monkey", "master",
  "sunshine", "princess", "shadow", "superman", "batman", "trustno1", "starwars", "whatever", "freedom", "michael",
  "jessica", "charlie", "jennifer", "hunter", "ashley", "thomas", "daniel", "summer", "winter", "spring", "autumn",
  "hello", "login", "secret", "computer", "internet", "cheese", "pepper", "ginger", "cookie", "buster", "matrix", "soccer",
  "hockey", "tigger", "killer", "harley", "ranger", "george", "andrea", "joshua", "maggie", "biteme", "access", "flower",
  "orange", "banana", "purple", "yellow", "silver", "golden", "diamond", "rainbow", "chocolate", "butterfly", "mustang",
  "corvette", "ferrari", "porsche", "mercedes", "jordan", "lakers", "yankees", "cowboys", "liverpool", "arsenal",
  "chelsea", "barcelona", "madrid", "manchester", "pokemon", "naruto", "mario", "zelda", "minecraft", "fortnite",
  "spiderman", "ironman", "avengers", "hellokitty", "angel", "heaven", "family", "friends", "friend", "lovely", "sweety",
  "baby", "babygirl", "honey", "sweet", "cutie", "beauty", "fuckyou", "asshole", "nothing", "nobody", "anything",
  "everything", "someone", "service", "support", "system", "server", "database", "manager", "office", "company",
  "business", "student", "teacher", "school", "college", "university", "doctor", "nurse", "hospital", "holiday", "vacation",
  "monday", "tuesday", "friday", "sunday", "january", "february", "march", "april", "august", "october", "november",
  "december", "london", "paris", "newyork", "sydney", "singapore", "malaysia", "america", "england", "canada", "india",
  "omni", "omnidoc", "document", "notes", "writer", "editor", "project",
];

const SUFFIXES: readonly string[] = [
  "", "1", "12", "123", "1234", "12345", "123456", "1234567", "!", "!!", "1!", "123!", "!123", "@123", "@1234", "#1", "#123",
  "01", "007", "69", "321", "111", "000", "777", "2019", "2020", "2021", "2022", "2023", "2024", "2025", "2026", "@2024",
  "@2025", "@2026", "!@#", "$$", "*", "?", "_1", "_123", "-123",
];

export const COMMON_PASSWORDS: ReadonlySet<string> = (() => {
  const set = new Set<string>();
  for (const word of LITERAL_COMMON) set.add(word.toLowerCase());
  for (const base of BASE_WORDS) for (const suffix of SUFFIXES) set.add(`${base}${suffix}`);
  return set;
})();

/** Number of hand-written entries (not counting the generated combinations). */
export const LITERAL_COMMON_COUNT = new Set(LITERAL_COMMON).size;

export function isCommonPassword(password: string): boolean {
  return COMMON_PASSWORDS.has(password.toLowerCase());
}
