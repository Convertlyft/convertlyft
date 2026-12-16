// App touch-ups #11, fix round 2 (2026-10-12) — common English words, for the
// draft gate's name check (seo-draft-gate.mjs). A capitalised word the site's
// own text never uses is a name candidate UNLESS it is an everyday English
// word: "Knuckles can be wider" is advice, "Rolex partners with us" is a claim.
//
// Static, bundled, base forms (the gate also tries -s, -es, -ies, -ing, -ed,
// -er, -ly). No package in the repo carries a word list, so this is ours:
// everyday English plus the plain vocabulary of shops, services and how-to
// copy. It deliberately holds no brand, place or person names. Known limit:
// a brand that is also an everyday word ("Apple", "Gap") passes at the start
// of a sentence. Pure data.
const WORDS = `
a able about above absolutely accept access accessory accident according account accurate achieve across act action active activity actual actually ad add addition additional address adjust admire adult advance advantage adventure advice advise affect afford afraid after afternoon again against age agent ago agree agreement ahead aim air alike alive all allow almost alone along already alright also alter alternative although always amazing among amount an ancient and anger angle angry animal anniversary announce annual another answer anxious any anybody anyone anything anyway anywhere apart apartment appear appearance apply appointment appreciate approach appropriate area argue arm armchair around arrange arrival arrive art article artist as aside ask asleep aspect assist assume at attach attempt attend attention attract attractive audience author autumn available average avoid awake aware away awesome awful
baby back background bad badly bag bake balance ball band bank bar bare barely base basic basically basis basket bath bathroom be beach bead beam bear beat beautiful beautifully beauty because become bed bedroom before begin beginner beginning behalf behave behind being belief believe bell belong below belt bench bend beneath benefit beside besides between beyond bid big bike bill bind bird birth birthday bit bite black blade blank blend blind block blog blood bloom blow blue board boat body boil bold bond bone bonus book boost boot border bored boring born borrow boss both bother bottle bottom bounce bound bow bowl box boy brain branch brave bread break breakfast breath breathe brick bride bridge brief bright brilliant bring broad broken brother brown brush bubble bucket budget build building bulk bunch burn burst bury bus business busy but butter button buy buyer by
cabinet cable cake calculate call calm camera camp can cancel candle cap capable capacity capital car card care career careful carefully carry case cash casual cat catch cause celebrate celebration cell centre center central certain certainly chain chair challenge chance change channel chapter character charge charm chart chat cheap check cheek cheer cheese chef chest chicken chief child childhood chip choice choose chop chosen church circle citizen city claim clarity class classic classroom clean clear clearly clever click client climate climb clip clock close closely closet cloth clothes clothing cloud club clue coast coat code coffee coin cold collar collect collection college colour color column combination combine come comfort comfortable command comment common communicate community company compare comparison compete complete completely complex comply component computer concern condition confidence confident confirm connect connection consider consistent constant contact contain content context continue contrast control convenient conversation cook cool copy core corner correct correctly cost cotton couch could count counter country couple courage course court cousin cover craft crafted crack cream create creative credit crew crisp crop cross crowd crown crucial cry cup curious current curve custom customer cut cute cycle
dad daily damage damp dance danger dark data date daughter day dead deal dear debate decide decision deep deeply define definitely degree delicate delicious delight deliver demand dense depend depth describe design desire desk detail determine develop device diamond did die diet differ difference different differently difficult dig digital dinner direct direction directly dirt dirty discover discuss dish display distance distinct divide do doctor document dog doll door double doubt down draw drawer dream dress drink drive drop dry due dull during dust duty download
each eager ear early earn earring earth ease easily easy eat edge edit effect effective effort egg either elegant element else elsewhere email emerald emotion employ empty enable end energy engage engagement engine enjoy enough ensure enter entire entirely entry environment equal equally error escape especially essential estimate etc even evening event eventually ever every everybody everyday everyone everything everywhere exact exactly example excellent except exchange excited exciting exercise exist expand expect expensive experience expert explain explore express extra extremely eye export
fabric face fact factor fade fail fair fairly faith fall false familiar family fan fancy far farm fashion fast fasten fat father fault favour favor favourite favorite fear feature feed feel feeling fellow female few field fight figure file fill film final finally find fine finger finish fire firm first fit fix flag flat flavour flavor flexible flight floor flow flower fly focus fold folk follow food foot for force foreign forever forget form formal former forward frame free freedom fresh friend friendly from front fruit full fully fun function fund funny further future
gain game gap garden gather gem general generally generous gentle gently get gift girl give glad glass glow go goal gold golden good goods grab grade gradually grain grand grandmother grant graph grass grateful great green greet grey gray grip ground group grow growth guess guest guide gym
habit hair half hall hand handle handmade hang happen happy hard hardly harm hat hate have he head health healthy hear heart heat heavy height hello help helpful her here hers herself hidden hide high highlight highly him himself hire his history hit hold hole holiday home honest honour honor hook hope horse hot hotel hour house how however huge human humour hundred hungry hurry hurt husband
i ice idea ideal identify if ignore ill image imagine immediately impact important impossible impress improve in inch include including income increase indeed independent indicate indoor individual industry influence inform information inside insight inspire instance instead instruction intend interest interesting interior into introduce invite involve iron issue it item its itself import
jacket job join joint joke journey joy judge juice jump just
keen keep key kid kind kindly king kit kitchen knee knife knock knot know knowledge knuckle
lab label lack lady land language large largely last late later laugh launch law lay layer lazy lead leaf lean learn least leather leave left leg less lesson let letter level library lie life lift light lightly like likely limit line link lip list listen little live lively living load local lock long look loop loose lose loss lot loud love lovely low luck lucky lunch luxury
machine mad magic main mainly maintain major make maker male man manage manner many map mark market marriage married match material matter maximum may maybe me meal mean meaning measure meat medium meet meeting member memory mention message metal method middle might mild mind mine minimum minor minute mirror miss mistake mix mobile model modern moment money mood moon moral more morning most mostly mother motion mount mouth move movement much music must my myself
nail name narrow natural naturally nature near nearby nearly neat necessary neck necklace need needle negative neither nervous never new newly news next nice night no nobody nod noise none nor normal normally north nose not note nothing notice novel now number nurse
object obvious obviously occasion occur ocean odd of off offer office often oil okay old on once one online only onto open opening operate opinion opportunity opposite option or orange order ordinary organic organise organize origin original other otherwise ought our ours ourselves out outdoor outer outfit outline outside oval over overall own owner
pace pack package page pain paint pair pale palm pan panel paper parent park part particular particularly partly partner party pass past path patient pattern pause pay peace peaceful pearl pen pencil pendant people per perfect perfectly perform perhaps period permanent person personal personally pet phone photo photograph pick picture piece pile pin pink pity place plain plan plant plastic plate platinum play pleasant please pleased pleasure plenty pocket point polish polite pool poor pop popular portion position positive possible possibly post pot potential pound pour power practical practice prefer prepare present press pressure pretty prevent previous price pride primary prince print prior private probably problem process produce product professional profile progress project promise proper properly protect proud prove provide public pull purchase pure purple purpose push put
quality quarter queen question quick quickly quiet quietly quite quote
race rain raise range rare rarely rate rather reach react read ready real reality realise realize really reason reasonable receive recent recently recognise recognize recommend record red reduce refer reflect regular regularly relate relationship relax release relief rely remain remember remind remove repair repeat replace reply report represent request require research reserve resize resist respect respond rest result return reveal review rich ride right ring rise risk road rock role roll roof room root rope rose rough round route routine row rub rule ruler run rush
sad safe safely safety sail salad salt same sample sand satisfy save say scale scarf scene schedule school scratch screen sea search season seat second secret section secure see seed seek seem select sell send sense sensitive sentence separate serious serve service set setting settle several shade shake shall shape share sharp she sheet shelf shell shift shine shiny ship shirt shoe shop shopping short shot should shoulder shout show shower shut shy sick side sight sign signal signature silent silk silver similar simple simply since sing single sister sit site situation size sizing skill skin skirt sky sleep sleeve slide slight slightly slim slip slow slowly small smart smell smile smooth snap snow so soap social sock soft softly soil solid solution solve some somebody someone something sometimes somewhat somewhere son song soon sorry sort soul sound source south space spare speak special specific speed spend spirit split spot spread spring square stable staff stage stair stand standard star start state statement station stay steady steel step stick still stone stop store story straight strange strap street strength stress stretch strict string strip strong structure student studio study stuff style subject success successful such suddenly suffer sugar suggest suit suitable summer sun supply support suppose sure surface surprise surround sweet swim switch symbol system sync
table tag tail take tale talk tall tap tape task taste tea teach team tear technique teeth tell temperature tend term terms test text than thank thanks that the their theirs them theme themselves then there therefore these they thick thin thing think third this thorough those though thought thread through throughout throw thumb thus ticket tidy tie tight tightly till time timeless tiny tip tired title to today together toilet tone too tool top topic total touch tough tour towards towel tower town toy track trade tradition traditional train transfer travel tray treat tree trend trial trick trip trouble true truly trust truth try turn twist type typical typically
ugly unable under underneath understand unique unit unless unlike until unusual up upon upper upset urban us use used useful user usual usually upload
valuable value van variety various vary version very view village visit visitor voice volume
wait wake walk wall want warm warmth warn wash watch water wave way we weak wealth wear weather wedding week weekend weigh weight welcome well west wet what whatever wheel when whenever where wherever whether which while white who whole whom whose why wide widely wife wild will willing win wind window wine winter wire wise wish with within without woman wonder wonderful wood wooden word work worker world worry worth would wrap wrist write writer wrong
yard yeah year yellow yes yet you young your yours yourself youth
zero zone
retail resident multiply evidence bullion wholesale estimate update
anklet bangle bracelet brooch carat karat checkout delivery engrave engraving faq gemstone jewel jeweller jeweler jewellery jewelry payment policy ruby sapphire sizes stud men women frequent frequently stack stacking purity aftercare
`;

// CVL-544 (2026-10-30): the plain vocabulary of software and website how-to copy, which a SaaS page's opening words and
// headings are made of ("Installation and common site builders", "Location and hosting details"). Still no brand: words
// that are also a product's name (segment, heap, drift, notion, render, clarity, slack) are left out on purpose.
const SOFTWARE_WORDS = `
install host skip detect integrate curate enroll register registration locate visible configure deploy embed toggle
script snippet plugin browser dashboard widget template login logout signup cookie consent server domain crawl index
cache query filter migrate debug log monitor alert notify automate funnel heatmap replay session metric analytics audit
benchmark workspace admin permission tier quota usage billing invoice subscription renew upgrade downgrade onboard setup
lightweight readiness overview footer header sidebar menu scroll input submit checkbox dropdown modal popup banner
layout desktop tablet app website webpage offline realtime workflow pipeline endpoint response payload bug patch beta
roadmap changelog docs documentation tutorial bot crawler robot sitemap schema markup metadata keyword ranking rank
traffic convert conversion retention churn cohort attribution campaign referral paid revenue privacy encrypt password
token credential verify authenticate authorize identity notification inbox newsletter unsubscribe preview draft publish
editor format video folder storage backup restore archive delete rename duplicate paste collaborate category synthetic
scan checker validate validator disallow typo retest rerun recheck web vital
`;

// CVL-544 r4 (the SEO v2 Lead's close-out, 10 Nov): everyday words that opened a brief's line or heading and were read
// as names ("Cheats …", "Master the …", "Eligibility: …"), and the other everyday openers one read of the stored gate
// output found (first words only; alchemy, compound, align and certify are also products' names, so out).
const R4_WORDS = 'cheat master eligible licence license profit property risky tailor translate transport flip refine';
export const COMMON_WORDS = new Set(`${WORDS} ${SOFTWARE_WORDS} ${R4_WORDS}`.split(/\s+/).filter(Boolean));
// CVL-544 r2 (review #1957): everyday words that are also plausible brands ("Trace", "Instrument"). Only a body line's
// first word with a lowercase word after it ("Trace the evidence: …"), a numbered item's verb, or a hyphen part
// ("AI-generated"); never in a heading or before a capital ("Trace AI found …", "Sensible Analytics" are names).
export const OPENER_WORDS = new Set('sensible anonymity technical indexability verification trace invent instrument generate'.split(' '));

/** The forms the gate tries before calling a word uncommon, two steps deep ("builders" → "builder" → "build"). */
export function isCommonWord(word, depth = 2) {
  const w = String(word ?? '').toLowerCase();
  if (!w) return false;
  const tries = [w];
  // CVL-544: the noun forms of a common verb or adjective ("installation", "detection", "enrollment", "awareness",
  // "ownership", "visibility"); a stem shorter than 4 letters is never tried ("onion" is not "on").
  const stem = (suffix, ...ends) => { if (w.endsWith(suffix) && w.length - suffix.length >= 4) for (const e of ends) tries.push(w.slice(0, -suffix.length) + e); };
  stem('ation', '', 'e'); stem('ion', '', 'e'); stem('ment', ''); stem('ness', ''); stem('ship', ''); stem('ility', 'le'); stem('ity', '', 'e');
  if (w.endsWith('ies')) tries.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('es')) tries.push(w.slice(0, -2));
  if (w.endsWith('s')) tries.push(w.slice(0, -1));
  if (w.endsWith('ing')) tries.push(w.slice(0, -3), `${w.slice(0, -3)}e`, w.slice(0, -4));
  if (w.endsWith('ed')) tries.push(w.slice(0, -2), w.slice(0, -1), w.slice(0, -3));
  if (w.endsWith('er')) tries.push(w.slice(0, -2), w.slice(0, -1));
  if (w.endsWith('ly')) tries.push(w.slice(0, -2));
  return tries.some((t) => COMMON_WORDS.has(t)) || (depth > 1 && tries.slice(1).some((t) => isCommonWord(t, depth - 1)));
}
