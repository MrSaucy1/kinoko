// Every naming habit the scanner has to understand, as a table. Sources: the
// naming pages of Plex and Jellyfin, the defaults of Sonarr and Radarr, and
// the usual anime and scene releases. Titles are examples of form, not content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMovie, parseEpisode, normKey, takeIds, isSpecialsDir } from '../src/parse.js';

// [path below /m, title, year, extra fields]
const MOVIES = [
  // Plex and Jellyfin documentation
  ['Avatar (2009).mkv', 'Avatar', 2009],
  ['Batman Begins (2005)/Batman Begins (2005).mp4', 'Batman Begins', 2005],
  ['Batman Begins (2005) {tmdb-272}/Batman Begins (2005) {tmdb-272}.mp4', 'Batman Begins', 2005, { tmdb_id: 272 }],
  ['Batman Begins (2005) {imdb-tt0372784}/file.mp4', 'Batman Begins', 2005, { imdb_id: 'tt0372784' }],
  ["Blade Runner (1982) {edition-Director's Cut}/Blade Runner (1982) {edition-Director's Cut}.mkv", 'Blade Runner', 1982, { edition: "Director's Cut" }],
  ['Blade Runner (1982)/Blade Runner (1982) {edition-Final Cut}.mkv', 'Blade Runner', 1982, { edition: 'Final Cut' }],
  ['The Dark Knight (2008)/The Dark Knight (2008) - pt1.mp4', 'The Dark Knight', 2008, { part: 1 }],
  ['The Dark Knight (2008)/The Dark Knight (2008) - pt2.mp4', 'The Dark Knight', 2008, { part: 2 }],
  ['Film (1986) [imdbid-tt12801262]/Film (1986) [imdbid-tt12801262].mkv', 'Film', 1986, { imdb_id: 'tt12801262' }],
  ['Film (2010) [tmdbid=1234]/Film.mkv', 'Film', 2010, { tmdb_id: 1234 }],
  ['Best Movie Ever (2019)/Best Movie Ever (2019) - 2160p.mkv', 'Best Movie Ever', 2019],
  ['Best Movie Ever (2019)/Best Movie Ever (2019) - Directors Cut.mp4', 'Best Movie Ever', 2019, { edition: "Director's Cut" }],
  ['Best Movie Ever (2019)/Best Movie Ever (2019)-cd1.mkv', 'Best Movie Ever', 2019, { part: 1 }],
  ['Best Movie Ever (2019)/Best Movie Ever (2019)-part2.mkv', 'Best Movie Ever', 2019, { part: 2 }],
  ['Heat {tmdb-949}/Heat.mkv', 'Heat', null, { tmdb_id: 949 }],
  ['Heat {tmdb-949}.mkv', 'Heat', null, { tmdb_id: 949 }],
  ['Heat (1995) [tt0113277].mkv', 'Heat', 1995, { imdb_id: 'tt0113277' }],
  // Radarr
  ['The Movie Title (2010)/The Movie Title (2010) {edition-Ultimate Extended Edition} [IMAX HYBRID][Bluray-1080p Proper][3D][DV HDR10][DTS 5.1][x264]-EVOLVE.mkv', 'The Movie Title', 2010, { edition: 'Ultimate Extended Edition' }],
  ['The Movie Title (2010) [imdbid-tt0066921]/The Movie Title (2010) [imdbid-tt0066921] - [Bluray-1080p Proper][DTS 5.1][x264]-EVOLVE.mkv', 'The Movie Title', 2010, { imdb_id: 'tt0066921' }],
  ['The.Movie.Title.2010.REPACK.1080p.BluRay.DTS.x264-EVOLVE.mkv', 'The Movie Title', 2010],
  ['Movie Title 2010 WEBDL-2160p.mkv', 'Movie Title', 2010],
  // Titles that begin with, or are, a "junk" word
  ['Dual (2022)/Dual (2022).mkv', 'Dual', 2022],
  ['Dual.2022.1080p.WEB-DL.mkv', 'Dual', 2022],
  ['Dutch (1991).mkv', 'Dutch', 1991],
  ['Multi (2019).mkv', 'Multi', 2019],
  ['Multi Man (2010).mkv', 'Multi Man', 2010],
  ['Extended (2012)/Extended.mkv', 'Extended', 2012],
  ['Imax (2001).mkv', 'Imax', 2001],
  ['Proper Binge (2015).mkv', 'Proper Binge', 2015],
  ['Proper Binge.mkv', 'Proper Binge', null],
  ['Dual.mkv', 'Dual', null],
  ['Going Dutch.mkv', 'Going Dutch', null],
  ['The Dutch Angle (2020).mkv', 'The Dutch Angle', 2020],
  ["Charlotte's Web (2006).mkv", "Charlotte's Web", 2006],
  ["Charlotte's.Web.2006.720p.mkv", "Charlotte's Web", 2006],
  ["Mr. Holland's Opus (1995).mkv", "Mr. Holland's Opus", 1995],
  ['Limitless.2011.Unrated.1080p.mkv', 'Limitless', 2011, { edition: 'Unrated' }],
  // Titles that are, or contain, a number or year
  ['1917.2019.1080p.mkv', '1917', 2019],
  ['1917 (2019)/1917 (2019).mkv', '1917', 2019],
  ['1917.mkv', '1917', null],
  ['2012 (2009).mkv', '2012', 2009],
  ['2012.2009.BluRay.1080p.mkv', '2012', 2009],
  ['1984 (1984).mkv', '1984', 1984],
  ['300 (2006).mkv', '300', 2006],
  ['300.2006.720p.mkv', '300', 2006],
  ['2001 A Space Odyssey (1968).mkv', '2001 A Space Odyssey', 1968],
  ['2001.A.Space.Odyssey.1968.2160p.UHD.mkv', '2001 A Space Odyssey', 1968],
  ['2001 A Space Odyssey.mkv', '2001 A Space Odyssey', null],
  ['Blade.Runner.2049.2017.2160p.UHD.BluRay.x265-GRP.mkv', 'Blade Runner 2049', 2017],
  ['Blade Runner 2049.mkv', 'Blade Runner 2049', null],
  ['Wonder.Woman.1984.2020.1080p.mkv', 'Wonder Woman 1984', 2020],
  ['Wonder Woman 1984 (2020).mkv', 'Wonder Woman 1984', 2020],
  ['Class of 1999 (1990).mkv', 'Class of 1999', 1990],
  ['Movie.1999.Remastered.1080p.BluRay.mkv', 'Movie', 1999, { edition: 'Remastered' }],
  ['Se7en (1995).mkv', 'Se7en', 1995],
  ['(500) Days of Summer (2009).mkv', '(500) Days of Summer', 2009],
  ['12 Angry Men (1957).mkv', '12 Angry Men', 1957],
  // Punctuation, brackets, other scripts
  ['[REC] (2007).mkv', 'REC', 2007],
  ['Birdman or (The Unexpected Virtue of Ignorance) (2014).mkv', 'Birdman or (The Unexpected Virtue of Ignorance)', 2014],
  ['WALL·E (2008).mkv', 'WALL·E', 2008],
  ['Amélie (2001).mkv', 'Amélie', 2001],
  ['千と千尋の神隠し (2001).mkv', '千と千尋の神隠し', 2001],
  ['もののけ姫.1997.1080p.mkv', 'もののけ姫', 1997],
  ['Брат (1997)/Брат (1997).mkv', 'Брат', 1997],
  ['Брат.2.2000.720p.mkv', 'Брат 2', 2000],
  ['기생충 (2019).mkv', '기생충', 2019],
  ['Ο Θίασος (1975).mkv', 'Ο Θίασος', 1975],
  // Folders and files that disagree
  ['Spider-Man Homecoming (2017)/whatever.1080p.mkv', 'Spider-Man Homecoming', 2017],
  ['Spider-Man Homecoming (2017)/smh.2017.1080p.mkv', 'Spider-Man Homecoming', 2017],
  ['Heat.1995.1080p.BluRay-GRP/heat-1080p-grp.mkv', 'Heat', 1995],
  ['Heat 1995/heat.mkv', 'heat', 1995],
  ['Films 2023/Oppenheimer (2023).mkv', 'Oppenheimer', 2023],
  ['Films 2023/Barbie.mkv', 'Barbie', null],
  ['Films (2023)/Barbie (2023).mkv', 'Barbie', 2023],
  ['Marvel (2008-2019)/Iron Man (2008).mkv', 'Iron Man', 2008],
  ['Star Wars (1977-2005)/Star Wars IV A New Hope (1977).mkv', 'Star Wars IV A New Hope', 1977],
  ['Best of 2019 (2019)/Other Film (2003).mkv', 'Other Film', 2003],
  ['Actie/Heat (1995).mkv', 'Heat', 1995],
  ['Film (2001)/CD1/film.avi', 'Film', 2001, { part: 1 }],
  ['Oude Schijf (1998)/title_t00.mkv', 'Oude Schijf', 1998],
  ['Oude Schijf/movie.mkv', 'Oude Schijf', null],
  ['Oude Schijf (1998)/BDMV/STREAM/00001.m2ts', 'Oude Schijf', 1998],
  ['(1995) Heat.mkv', 'Heat', 1995],
  ['Dune Part 2.mkv', 'Dune Part 2', null],
  ['Dune.Part.Two.2024.1080p.mkv', 'Dune Part Two', 2024],
  ['Film [2005].mkv', 'Film', 2005],
  ['Some.Film.1080p.WEB.h264-GRP.mkv', 'Some Film', null],
  ['Some Film NL.mkv', 'Some Film', null],
  ['Some Film (1080p BluRay x265 Group).mkv', 'Some Film', null],
  ['Kill_Bill_Vol_1_2003_1080p.mkv', 'Kill Bill Vol 1', 2003],
  ['Up.mkv', 'Up', null],
];

test(`movies: ${MOVIES.length} names`, () => {
  const bad = [];
  for (const [p, title, year, extra = {}] of MOVIES) {
    const got = parseMovie(`/m/${p}`, '/m'), want = { title, year, ...extra };
    try { assert.deepEqual(got, want); } catch { bad.push(`${p}\n    kreeg    ${JSON.stringify(got)}\n    verwacht ${JSON.stringify(want)}`); }
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
});

// [path below /s, title, season, episode or list, extra fields to check]
const EPISODES = [
  // Plex, Jellyfin and Sonarr documentation
  ["Breaking Bad/Season 01/Breaking Bad - S01E02 - Cat's in the Bag.mkv", 'Breaking Bad', 1, 2, { name: "Cat's in the Bag" }],
  ['Band of Brothers (2001)/Season 01/Band of Brothers (2001) - s01e01 - Currahee.mkv', 'Band of Brothers', 1, 1, { year: 2001, name: 'Currahee' }],
  ["Grey's Anatomy (2005)/Season 02/Grey's Anatomy (2005) - s02e01-e03.avi", "Grey's Anatomy", 2, [1, 2, 3]],
  ['Series Name A (2010)/Season 01/Series Name A S01E01.mkv', 'Series Name A', 1, 1, { year: 2010 }],
  ['Series Name A (2010)/Season 01/Series Name A S01E01-E02.mkv', 'Series Name A', 1, [1, 2], { name: '' }],
  ['Series Name A (2010) [tvdbid-79168]/Season 1/Episode 3.mkv', 'Series Name A', 1, 3, { tvdb_id: 79168 }],
  ['Doctor Who (1963) {tvdb-76107}/Season 01/Doctor Who (1963) - s01e01.mp4', 'Doctor Who', 1, 1, { year: 1963, tvdb_id: 76107, yearSure: true }],
  ['Series (2018) [imdbid-tt0944947]/Season 1/S01E01.mkv', 'Series', 1, 1, { imdb_id: 'tt0944947' }],
  ['The Series Title! (2010)/Season 01/The Series Title! (2010) - S01E01 - Episode Title 1 [AMZN WEBDL-1080p Proper][DV HDR10][DTS 5.1][x264]-RlsGrp.mkv', 'The Series Title!', 1, 1],
  ['The Series Title! (2010)/Season 01/The Series Title! (2010) - S01E01-02-03 - Episode Title.mkv', 'The Series Title!', 1, [1, 2, 3]],
  ['The Series Title! (2010)/Season 01/The Series Title! (2010) - S01E01 - 001 - Episode Title.mkv', 'The Series Title!', 1, 1],
  ['The Series Title! (2010)/2013/The Series Title! (2010) - 2013-10-30 - Episode Title 1.mkv', 'The Series Title!', 2013, 1030, { airDate: '2013-10-30', name: 'Episode Title 1' }],
  // More than one episode in a file
  ['Show/Show S01E01E02.mkv', 'Show', 1, [1, 2]],
  ['Show/Show.S01E02E03E04.720p.mkv', 'Show', 1, [2, 3, 4]],
  ['Show/Show S01E02-S01E03.mkv', 'Show', 1, [2, 3]],
  ['Show/Show S01E02+E03.mkv', 'Show', 1, [2, 3]],
  ['Show/Show S01E02-03 Naam.mkv', 'Show', 1, [2, 3], { name: 'Naam' }],
  ['Show/Show 1x02-1x03.mkv', 'Show', 1, [2, 3]],
  ['Show/Show 1x02x03.mkv', 'Show', 1, [2, 3]],
  ['Show/Show S01E05 - 10 Things.mkv', 'Show', 1, 5, { name: '10 Things' }],
  ['Show/Show.S01E01-1080p.mkv', 'Show', 1, 1],
  ['Show/Show.S01E01-720p.mkv', 'Show', 1, 1],
  // Loose spellings
  ['The.Office.US.S03E12.720p.HDTV.mkv', 'The Office US', 3, 12, { name: '' }],
  ['Show/show.1x03.mkv', 'Show', 1, 3],
  ['Show/Show S1 E2.mkv', 'Show', 1, 2],
  ['Show/Show.S01.E02.mkv', 'Show', 1, 2],
  ['Show/Show S01EP02.mkv', 'Show', 1, 2],
  ['Show/Show S01E01v2.mkv', 'Show', 1, 1],
  ['Show/Show Season 1 Episode 2.mkv', 'Show', 1, 2],
  ['Show/Show S2021E03.mkv', 'Show', 2021, 3],
  ['Show/Show S01E100.mkv', 'Show', 1, 100],
  ['Show/Show S01E1015.mkv', 'Show', 1, 1015],
  ['Show/Show.1920x1080.S01E04.mkv', 'Show', 1, 4],
  ['24/Season 01/24 - S01E05.mkv', '24', 1, 5],
  ['1923 (2022)/Season 1/1923.S01E01.mkv', '1923', 1, 1, { year: 2022 }],
  ['1923.S01E01.1080p.mkv', '1923', 1, 1],
  ['The.100.S02E03.mkv', 'The 100', 2, 3],
  ['Mr. Robot/Season 1/Mr. Robot - S01E01.mkv', 'Mr. Robot', 1, 1],
  ['Agents.of.S.H.I.E.L.D.S02E01.mkv', 'Agents of S.H.I.E.L.D.', 2, 1],
  // Season folders in many languages
  ['Dark (2017)/Seizoen 2/05 - Lost and Found.mkv', 'Dark', 2, 5, { year: 2017, name: 'Lost and Found' }],
  ['Serie/Temporada 2/05.mkv', 'Serie', 2, 5], ['Serie/Saison 2/05.mkv', 'Serie', 2, 5], ['Serie/Stagione 3/05.mkv', 'Serie', 3, 5],
  ['Serie/Säsong 2/05.mkv', 'Serie', 2, 5], ['Serie/Sesong 2/05.mkv', 'Serie', 2, 5], ['Serie/Sæson 2/05.mkv', 'Serie', 2, 5],
  ['Serie/Kausi 2/05.mkv', 'Serie', 2, 5], ['Serie/Staffel 2/05.mkv', 'Serie', 2, 5], ['Serie/Sezon 2/05.mkv', 'Serie', 2, 5],
  ['Serie/Sezonul 2/05.mkv', 'Serie', 2, 5], ['Сериал/Сезон 2/05.mkv', 'Сериал', 2, 5], ['Сериал/2 сезон/05.mkv', 'Сериал', 2, 5],
  ['Dizi/2. Sezon/05.mkv', 'Dizi', 2, 5], ['剧集/第2季/05.mkv', '剧集', 2, 5], ['ドラマ/シーズン2/05.mkv', 'ドラマ', 2, 5], ['드라마/시즌 2/05.mkv', '드라마', 2, 5],
  ['Serie/S02/05.mkv', 'Serie', 2, 5], ['Serie/season_02/05.mkv', 'Serie', 2, 5], ['Serie/Season 2 (2019)/05.mkv', 'Serie', 2, 5],
  ['Serie/Serie Saison 1 Épisode 2.mkv', 'Serie', 1, 2], ['Serie/Serie Temporada 1 Capítulo 2.mkv', 'Serie', 1, 2], ['Serie/Serie Staffel 1 Folge 2.mkv', 'Serie', 1, 2],
  ['Serie/Serie Seizoen 1 Aflevering 2.mkv', 'Serie', 1, 2], ['Сериал/Сериал Сезон 1 Серия 2.mkv', 'Сериал', 1, 2], ['剧集/剧集 第1季 第2集.mkv', '剧集', 1, 2],
  // Specials
  ['Show/Specials/Show S00E01.mkv', 'Show', 0, 1],
  ['Show/Season 00/Show - S00E02 - Special.mkv', 'Show', 0, 2, { name: 'Special' }],
  ['Show/Specials/01 - Making of.mkv', 'Show', 0, 1, { name: 'Making of' }],
  ['Show/Speciali/03.mkv', 'Show', 0, 3],
  ['Show/OVA/02.mkv', 'Show', 0, 2],
  ['Show/Show OVA 2.mkv', 'Show', 0, 2],
  // By date
  ['Daily/Daily.2024.03.05.Guest.Name.1080p.WEB.mkv', 'Daily', 2024, 305, { airDate: '2024-03-05', name: 'Guest Name' }],
  ['Daily/2024-03-05.mkv', 'Daily', 2024, 305, { airDate: '2024-03-05' }],
  ['Daily/Daily Show 2024-04-05.mkv', 'Daily', 2024, 405],
  ['Daily/Daily - 05-03-2024.mkv', 'Daily', 2024, 305, { airDate: '2024-03-05' }],
  ['Daily/Daily 20240305.mkv', 'Daily', 2024, 305, { airDate: '2024-03-05' }],
  ['The Report (2005)/Season 08/The Report - 2011-11-15 - Guest.avi', 'The Report', 2011, 1115, { name: 'Guest' }],
  // Anime: groups, absolute numbers, versions, checksums
  ['Anime/[SubsPlease] Anime - 05 (1080p) [ABCD1234].mkv', 'Anime', 1, 5, { name: '' }],
  ['[SubsPlease] Sousou no Frieren - 12 (1080p) [F02B9CEE].mkv', 'Sousou no Frieren', 1, 12],
  ['[Erai-raws] One Piece - 1071 [1080p][Multiple Subtitle].mkv', 'One Piece', 1, 1071],
  ['One Piece/One Piece - 1015.mkv', 'One Piece', 1, 1015],
  ['One Piece/One Piece - 1015 - Titel.mkv', 'One Piece', 1, 1015, { name: 'Titel' }],
  ['One Piece/One.Piece.E1071.1080p.mkv', 'One Piece', 1, 1071],
  ['Mob Psycho 100/Mob Psycho 100 - 05.mkv', 'Mob Psycho 100', 1, 5],
  ['Mob Psycho 100 - 05.mkv', 'Mob Psycho 100', 1, 5],
  ['86/86 - 03.mkv', '86', 1, 3],
  ['86/[Group] 86 - 05 [1080p].mkv', '86', 1, 5],
  ['[Group] Title - 05v2 [720p].mkv', 'Title', 1, 5],
  ['[Group] Title S2 - 05 [1080p].mkv', 'Title', 2, 5],
  ['[Group] Title 2nd Season - 05 [1080p].mkv', 'Title', 2, 5],
  ['[Group] Title - 05-06 [1080p].mkv', 'Title', 1, [5, 6]],
  ['[Group]_Title_-_07_[BD_1080p].mkv', 'Title', 1, 7],
  ['Title/Title Episode 12.mkv', 'Title', 1, 12],
  ['Title/Title #12.mkv', 'Title', 1, 12],
  ['Title/[Group] Title [08][1080p].mkv', 'Title', 1, 8],
  ['アニメ/アニメ 第12話.mkv', 'アニメ', 1, 12],
  // Numbers on their own, mini-series
  ['Show/Season 2/05.mkv', 'Show', 2, 5],
  ['Show/05.mkv', 'Show', 1, 5],
  ['Show/Show 05.mkv', 'Show', 1, 5],
  ['Show/Show.05.720p.mkv', 'Show', 1, 5],
  ['Show/Show Part 2.mkv', 'Show', 1, 2],
  ['Show/Show 2of6.mkv', 'Show', 1, 2],
  ['Show/Season 1/Disc 2/05.mkv', 'Show', 1, 5],
  // Folder layouts
  ['Show.S02.1080p.WEB-GRP/Show.S02E03.1080p.WEB-GRP.mkv', 'Show', 2, 3],
  ['Show S01/Show.S01E01.mkv', 'Show', 1, 1],
  ['Show/Show Season 2/03.mkv', 'Show', 2, 3],
  ['Show/Season 2 (2010)/03.mkv', 'Show', 2, 3],
  ['Attack on Titan Season 2/05.mkv', 'Attack on Titan', 2, 5],
  ['Show/Season 1/Show.S01E04.720p-GRP/show.s01e04.mkv', 'Show', 1, 4],
  ['Anime/Naruto/Season 1/Naruto S01E01.mkv', 'Naruto', 1, 1],
  ['Anime/Frieren/Frieren - 05.mkv', 'Frieren', 1, 5],
  ['Season 1/Dark S01E02.mkv', 'Dark', 1, 2],
];

test(`episodes: ${EPISODES.length} names`, () => {
  const bad = [];
  for (const [p, title, season, ep, extra = {}] of EPISODES) {
    const got = parseEpisode(`/s/${p}`, '/s'), list = Array.isArray(ep) ? ep : [ep];
    try {
      assert.ok(got);
      assert.deepEqual([got.title, got.season, got.episodes || [got.episode], got.episode], [title, season, list, list[0]]);
      for (const [k, v] of Object.entries(extra)) assert.deepEqual(got[k], v);
    } catch { bad.push(`${p}\n    kreeg ${JSON.stringify(got)}`); }
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
});

test('a library that points at one show takes its name from that folder', () => {
  assert.deepEqual(parseEpisode('/tv/Dark/Season 1/02.mkv', '/tv/Dark'), { title: 'Dark', year: null, season: 1, episode: 2, name: '' });
});

test('what holds no episode number is refused, not guessed', () => {
  for (const p of ['Show/Making of.mkv', 'Show/Season 1/Trailer.mkv', 'Losse Film (2019).mkv', 'Show/Show 1080p.mkv', 'Show/Show - Pilot H.264.mkv', 'Show/Show - Pilot 5.1.mkv']) assert.equal(parseEpisode(`/s/${p}`, '/s'), null, p);
});

test('ids are read from every known notation and removed from the name', () => {
  assert.deepEqual(takeIds('X {imdb-tt1234567} [tmdbid-12] [tvdb=34]').ids, { imdb_id: 'tt1234567', tmdb_id: 12, tvdb_id: 34 });
  assert.deepEqual(takeIds('X [tt1234567]').ids, { imdb_id: 'tt1234567' });
  assert.deepEqual(takeIds('X (1995) [1080p]').ids, {});
});

test('keys: every script keeps its letters, accents and articles do not matter', () => {
  const keys = ['千と千尋の神隠し', 'もののけ姫', 'Брат', 'Сталкер', 'Ο Θίασος', '기생충', 'الفيل الأزرق', 'शोले'].map((t) => normKey(t, 2001));
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys) assert.ok(k.length > 6, k);
  assert.equal(normKey('Straße'), normKey('STRASSE'));
  assert.equal(normKey('Smørrebrød'), 'smorrebrod');
  assert.equal(normKey('The Avengers: Endgame', 2019), 'avengers endgame|2019');
  assert.notEqual(normKey('!!!'), '');
});

test('specials folders are recognised', () => {
  for (const n of ['Specials', 'Special', 'Speciales', 'Spécial', 'OVA', 'Especiales', '特典']) assert.ok(isSpecialsDir(n), n);
  for (const n of ['Extras', 'Season 1', 'Special Ops']) assert.ok(!isSpecialsDir(n), n);
});
