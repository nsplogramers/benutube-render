'use strict';

const cacheStore = new Map();
const CacheService = {
  getScriptCache: () => ({
    get(key) {
      const hit = cacheStore.get(key);
      if (!hit || hit.expires < Date.now()) return null;
      return hit.value;
    },
    put(key, value, seconds) {
      cacheStore.set(key, { value, expires: Date.now() + seconds * 1000 });
    }
  })
};

async function httpFetch_(url, options = {}) {
  const headers = Object.assign({}, options.headers);
  if (options.contentType) headers['Content-Type'] = options.contentType;
  const response = await fetch(url, {
    method: (options.method || 'get').toUpperCase(),
    headers,
    body: options.payload,
    signal: AbortSignal.timeout(15000)
  });
  const text = await response.text();
  return { getResponseCode: () => response.status, getContentText: () => text };
}

function fetchAll_(requests) {
  return Promise.all(requests.map(({ url, ...options }) => httpFetch_(url, options)));
}

var INNERTUBE_CLIENTS = [
  {
    name: 'ANDROID_VR',
    needsVisitorId: true,
    context: {
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.60.19',
        androidSdkVersion: 32,
        osName: 'Android',
        osVersion: '12L',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        hl: 'ja',
        gl: 'JP'
      }
    },
    userAgent: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; Quest 3) gzip'
  },
  {
    name: 'ANDROID',
    needsVisitorId: false,
    context: {
      client: {
        clientName: 'ANDROID',
        clientVersion: '20.03.35',
        osName: 'Android',
        osVersion: '14',
        androidSdkVersion: 34,
        hl: 'ja',
        gl: 'JP'
      }
    },
    userAgent: 'com.google.android.youtube/20.03.35 (Linux; U; Android 14) gzip'
  },
  {
    name: 'IOS',
    needsVisitorId: false,
    context: {
      client: {
        clientName: 'IOS',
        clientVersion: '20.03.02',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.2.1.22C161',
        hl: 'ja',
        gl: 'JP'
      }
    },
    userAgent: 'com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2_1 like Mac OS X)'
  },
  {
    name: 'WEB',
    needsVisitorId: false,
    context: {
      client: {
        clientName: 'WEB',
        clientVersion: '2.20260708.00.00',
        hl: 'ja',
        gl: 'JP'
      }
    },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
  }
];

async function getVideoInfo(videoId) {
  if (!isVideoId_(videoId)) return { success: false, error: '動画IDが不正です' };

  var debugLogs = [];
  debugLogs.push('[getVideoInfo] Innertube API 取得開始: ' + videoId);

  var info = {
    videoId: videoId,
    title: 'YouTube Video',
    author: 'YouTube Channel',
    thumbnail: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg',
    description: '',
    viewCount: ''
  };

  try {
    var playerResp = await fetchInnertube_('player', {
      videoId: videoId
    });

    if (playerResp && playerResp.videoDetails) {
      var vd = playerResp.videoDetails;
      if (vd.title) info.title = vd.title;
      if (vd.author) info.author = vd.author;
      if (vd.shortDescription) info.description = vd.shortDescription;
      if (vd.viewCount) info.viewCount = fmtCount_(vd.viewCount);
      debugLogs.push('[getVideoInfo] Innertube videoDetails 取得成功: ' + info.title);
    } else {
      debugLogs.push('[getVideoInfo] Innertube videoDetails が空です');
    }
  } catch (e) {
    debugLogs.push('[getVideoInfo] Innertube 例外: ' + e.toString());
  }

  return { success: true, info: info, debugLogs: debugLogs };
}

async function getVideoStreams(videoId) {
  if (!isVideoId_(videoId)) return { success: false, error: '動画IDが不正です' };

  var debugLogs = [];
  debugLogs.push('[getVideoStreams] Innertube API ストリーム抽出開始: ' + videoId);

  var streamUrl = '';
  var hlsUrl = '';
  var educationUrl = 'https://www.youtubeeducation.com/embed/' + videoId + '?autoplay=1&enablejsapi=1';
  var nocookieUrl = 'https://www.youtube-nocookie.com/embed/' + videoId + '?autoplay=1&enablejsapi=1';
  var vids = [];
  var audios = [];
  var resolutionsSet = {};
  var clientUsed = '';

  for (var i = 0; i < INNERTUBE_CLIENTS.length; i++) {
    var c = INNERTUBE_CLIENTS[i];
    try {
      debugLogs.push('[getVideoStreams] クライアント試行: ' + c.name);
      var clientCtx = JSON.parse(JSON.stringify(c.context));

      if (c.needsVisitorId) {
        try {
          var vResp = await httpFetch_('https://youtubei.googleapis.com/youtubei/v1/visitor_id?prettyPrint=false', {
            method: 'post',
            contentType: 'application/json',
            payload: JSON.stringify({ context: clientCtx }),
            muteHttpExceptions: true,
            headers: { 'User-Agent': c.userAgent }
          });
          if (vResp.getResponseCode() === 200) {
            var vJson = JSON.parse(vResp.getContentText());
            if (vJson.responseContext && vJson.responseContext.visitorData) {
              clientCtx.client.visitorData = vJson.responseContext.visitorData;
            }
          }
        } catch (_) {}
      }

      var resp = await httpFetch_('https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({
          context: clientCtx,
          videoId: videoId,
          contentCheckOk: true,
          racyCheckOk: true
        }),
        muteHttpExceptions: true,
        headers: { 'User-Agent': c.userAgent }
      });

      var code = resp.getResponseCode();
      if (code === 200) {
        var data = JSON.parse(resp.getContentText());
        var pStatus = (data.playabilityStatus && data.playabilityStatus.status) || 'NO_STATUS';
        debugLogs.push('[getVideoStreams] ' + c.name + ' 応答ステータス: ' + pStatus);

        if (pStatus === 'OK' && data.streamingData) {
          var sd = data.streamingData;

          if (sd.hlsManifestUrl && !hlsUrl) {
            hlsUrl = sd.hlsManifestUrl;
            debugLogs.push('[getVideoStreams] HLSマニフェスト取得 (' + c.name + ')');
          }

          if (sd.formats && sd.formats.length > 0) {
            for (var f = 0; f < sd.formats.length; f++) {
              var fmt = sd.formats[f];
              var url = parseUrl_(fmt);
              if (url) {
                var height = fmt.height || (fmt.qualityLabel ? parseInt(fmt.qualityLabel, 10) : 360);
                if (height) resolutionsSet[height] = true;
                vids.push({
                  url: url,
                  format_id: String(fmt.itag),
                  height: height,
                  ext: (fmt.mimeType && fmt.mimeType.indexOf('webm') >= 0) ? 'webm' : 'mp4',
                  qualityLabel: fmt.qualityLabel || (height + 'p'),
                  isCombined: true,
                  clientKey: c.name
                });
                if (!streamUrl) streamUrl = url;
              }
            }
          }

          if (sd.adaptiveFormats && sd.adaptiveFormats.length > 0) {
            for (var a = 0; a < sd.adaptiveFormats.length; a++) {
              var af = sd.adaptiveFormats[a];
              var aUrl = parseUrl_(af);
              if (aUrl) {
                var isAudio = af.mimeType && af.mimeType.indexOf('audio/') >= 0;
                var ext = (af.mimeType && af.mimeType.indexOf('webm') >= 0) ? 'webm' : (isAudio ? 'm4a' : 'mp4');
                if (isAudio) {
                  var abr = af.averageBitrate ? Math.round(af.averageBitrate / 1000) : (af.bitrate ? Math.round(af.bitrate / 1000) : 128);
                  audios.push({
                    url: aUrl,
                    format_id: String(af.itag),
                    ext: ext,
                    abr: abr,
                    isDefault: !af.audioTrack || !!af.audioTrack.audioIsDefault,
                    track: (af.audioTrack && af.audioTrack.displayName) || '',
                    xtags: af.xtags || '',
                    clientKey: c.name
                  });
                } else {
                  var aHeight = af.height || (af.qualityLabel ? parseInt(af.qualityLabel, 10) : 0);
                  if (aHeight) resolutionsSet[aHeight] = true;
                  vids.push({
                    url: aUrl,
                    format_id: String(af.itag),
                    height: aHeight,
                    ext: ext,
                    qualityLabel: af.qualityLabel || (aHeight + 'p'),
                    isCombined: false,
                    clientKey: c.name
                  });
                }
              }
            }
          }

          debugLogs.push('[getVideoStreams] 抽出完了 (' + c.name + '): 映像=' + vids.length + ', 音声=' + audios.length);
          if (vids.length || audios.length || hlsUrl) {
            if (!clientUsed) clientUsed = c.name;
            if ((vids.some(function(v) { return v.isCombined; }) || (vids.length && audios.length)) && hlsUrl) {
              break;
            }
          }
        }
      } else {
        debugLogs.push('[getVideoStreams] ' + c.name + ' HTTPエラー: ' + code);
      }
    } catch (e) {
      debugLogs.push('[getVideoStreams] ' + c.name + ' 例外: ' + e.toString());
    }
  }

  var resolutions = Object.keys(resolutionsSet).map(function(k) { return parseInt(k, 10); }).sort(function(a, b) { return b - a; });

  return {
    success: (vids.length > 0 || audios.length > 0 || !!hlsUrl),
    videoId: videoId,
    clientUsed: clientUsed,
    streamUrl: streamUrl,
    hlsUrl: hlsUrl,
    educationUrl: educationUrl,
    nocookieUrl: nocookieUrl,
    vids: vids,
    audios: audios,
    resolutions: resolutions,
    debugLogs: debugLogs
  };
}

async function searchVideos(query) {
  var q = String(query || '').trim();
  if (!q) return { success: false, error: '検索キーワードが空です' };

  var ref = parseYouTubeUrl_(q);
  if (ref) {
    if (ref.videoId) return { isDirect: true, videoId: ref.videoId, playlistId: ref.playlistId || '' };
    if (ref.playlistId) return { isPlaylist: true, playlistId: ref.playlistId };
    return { isChannel: true, channel: ref.channel };
  }
  if (isVideoId_(q) && await videoExists_(q)) return { isDirect: true, videoId: q, playlistId: '' };

  var data = await fetchInnertube_('search', { query: q });
  if (!data) return { success: false, error: '検索APIに接続できませんでした' };
  var result = parsePage_(data.contents);
  if (!result.items.length && !result.channels.length && !result.playlists.length) {
    return { success: false, error: '検索結果が見つかりませんでした' };
  }
  result.success = true;
  return result;
}

async function getMore(token, kind) {
  var endpoint = kind === 'search' || kind === 'next' ? kind : 'browse';
  var data = token && await fetchInnertube_(endpoint, { continuation: String(token) });
  if (!data) return { success: false, error: '続きを取得できませんでした' };
  var result = parsePage_(data);
  result.success = true;
  return result;
}

async function getTrendingVideos() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('trending');
  if (cached) return JSON.parse(cached);

  var requests = ['音楽', 'ゲーム', 'ニュース', 'エンタメ'].map(function(q) {
    return innertubeRequest_('search', { query: q, params: 'CAMSBAgDEAE=' });
  });
  var items = [];
  try {
    items = interleave_((await fetchAll_(requests)).map(function(resp) {
      return resp.getResponseCode() === 200 ? parseVideoList_(JSON.parse(resp.getContentText()).contents) : [];
    }));
  } catch (e) {
    console.warn(String(e));
  }
  if (!items.length) return { success: true, items: getPresetVideos_(), isPreset: true };

  var result = { success: true, items: items };
  putCache_(cache, 'trending', result, 1800);
  return result;
}

async function getShortsFeed() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('shorts_feed');
  if (cached) return JSON.parse(cached);

  var queries = ['#shorts 日本', '#shorts 音楽', '#shorts ゲーム', '#shorts おもしろ'];
  var requests = queries.map(function(q) {
    return innertubeRequest_('search', { query: q, params: 'EgIYAQ%3D%3D' });
  });
  var items = [];
  try {
    items = interleave_((await fetchAll_(requests)).map(function(resp) {
      if (resp.getResponseCode() !== 200) return [];
      return parseVideoList_(JSON.parse(resp.getContentText()).contents).map(function(v) {
        v.isShort = true;
        return v;
      });
    }), 36);
  } catch (e) {
    console.warn(String(e));
  }
  if (!items.length) {
    return { success: true, items: [] };
  }
  var result = { success: true, items: items };
  putCache_(cache, 'shorts_feed', result, 900);
  return result;
}

async function getWatchPage(videoId) {
  if (!isVideoId_(videoId)) return { success: false, error: '動画IDが不正です' };
  var data = await fetchInnertube_('next', { videoId: videoId });
  var results = data && data.contents && data.contents.twoColumnWatchNextResults;
  if (!results) return { success: false, error: '動画ページを取得できませんでした' };

  var primary = findAll_(results.results, 'videoPrimaryInfoRenderer')[0] || {};
  var secondary = findAll_(results.results, 'videoSecondaryInfoRenderer')[0] || {};
  var owner = (secondary.owner && secondary.owner.videoOwnerRenderer) || {};
  var count = (primary.viewCount && primary.viewCount.videoViewCountRenderer) || {};
  var like = findAll_(primary.videoActions, 'buttonViewModel').filter(function(b) { return b.iconName === 'LIKE'; })[0];
  var related = parsePage_(results.secondaryResults);
  var commentsToken = '';
  findAll_(results.results, 'itemSectionRenderer').forEach(function(section) {
    if (section.sectionIdentifier === 'comment-item-section') commentsToken = findContinuation_(section);
  });

  return {
    success: true,
    videoId: videoId,
    title: extractText_(primary.title),
    author: extractText_(owner.title),
    channelId: browseId_(owner.navigationEndpoint),
    avatar: thumbUrl_(owner.thumbnail),
    subscribers: extractText_(owner.subscriberCountText),
    likes: (like && like.title) || '',
    views: extractText_(count.viewCount),
    date: extractText_(primary.dateText),
    description: extractText_(secondary.attributedDescription) || extractText_(secondary.description),
    related: related.items.filter(function(v) { return v.videoId !== videoId; }),
    relatedContinuation: related.continuation,
    commentsToken: commentsToken
  };
}

async function getComments(token) {
  var data = token && await fetchInnertube_('next', { continuation: String(token) });
  if (!data) return { success: false, error: 'コメントを取得できませんでした' };
  return parseComments_(data);
}

async function getChannel(ref) {
  var id = await resolveChannelId_(ref);
  if (!id) return { success: false, error: 'チャンネルが見つかりませんでした' };
  var data = await fetchInnertube_('browse', { browseId: id });
  if (!data || !data.metadata) return { success: false, error: alertText_(data) || 'チャンネルを取得できませんでした' };

  var meta = data.metadata.channelMetadataRenderer || {};
  var header = findAll_(data.header, 'pageHeaderViewModel')[0] || {};
  var details = [];
  findAll_(header.metadata, 'metadataParts').forEach(function(parts) {
    parts.forEach(function(p) {
      var text = extractText_(p.text);
      if (text) details.push(text);
    });
  });
  var tabs = [];
  channelTabs_(data).forEach(function(tab) {
    var key = tabKey_(tab);
    if (key) tabs.push({ key: key, params: (tab.endpoint.browseEndpoint && tab.endpoint.browseEndpoint.params) || '' });
  });

  return {
    success: true,
    channel: {
      id: id,
      title: meta.title || '',
      description: meta.description || '',
      thumbnail: thumbUrl_(meta.avatar),
      banner: thumbUrl_(findAll_(header.banner, 'image')[0]),
      details: details.join(' • ')
    },
    tabs: tabs
  };
}

async function getChannelTab(channelId, key, params) {
  var defaults = {
    videos: 'EgZ2aWRlb3PyBgQKAjoA',
    shorts: 'EgZzaG9ydHPyBgUKA5oBAA%3D%3D',
    streams: 'EgdzdHJlYW1z8gYECgJ6AA%3D%3D',
    playlists: 'EglwbGF5bGlzdHPyBgQKAkIA',
    posts: 'EgVwb3N0c_IGBAoCSgA%3D'
  };
  if (!defaults[key] || !/^UC[\w-]{22}$/.test(channelId)) return { success: false, error: '指定が不正です' };
  var data = await fetchInnertube_('browse', { browseId: channelId, params: params || defaults[key] });
  if (!data) return { success: false, error: 'チャンネルの情報を取得できませんでした' };

  var selected = channelTabs_(data).filter(function(t) { return t.selected; })[0];
  if (selected && tabKey_(selected) && tabKey_(selected) !== key) {
    return { success: true, items: [], channels: [], playlists: [], posts: [], continuation: '' };
  }
  var result = parsePage_(selected ? selected.content : data.contents);
  result.success = true;
  return result;
}

async function getPlaylist(playlistId) {
  var id = String(playlistId || '');
  if (!/^[\w-]{2,}$/.test(id)) return { success: false, error: '再生リストIDが不正です' };

  if (id.indexOf('RD') === 0) {
    var body = { playlistId: id };
    if (id.length === 13) body.videoId = id.slice(2);
    var mix = await fetchInnertube_('next', body);
    var panel = mix && mix.contents && mix.contents.twoColumnWatchNextResults &&
      mix.contents.twoColumnWatchNextResults.playlist && mix.contents.twoColumnWatchNextResults.playlist.playlist;
    var mixItems = panel ? parseVideoList_(panel.contents) : [];
    if (!mixItems.length) return { success: false, error: 'ミックスリストを取得できませんでした' };
    return { success: true, playlistId: id, title: panel.title || 'ミックス', author: '', items: mixItems, continuation: '' };
  }

  var data = await fetchInnertube_('browse', { browseId: 'VL' + id });
  var tab = data && findAll_(data.contents, 'tabRenderer')[0];
  var items = tab ? parseVideoList_(tab.content, true) : [];
  if (!items.length) return { success: false, error: alertText_(data) || '再生リストを取得できませんでした（非公開または空の可能性があります）' };

  var meta = (data.metadata && data.metadata.playlistMetadataRenderer) || {};
  var old = (data.header && data.header.playlistHeaderRenderer) || {};
  var owner = findAll_(data.sidebar, 'videoOwnerRenderer')[0];
  return {
    success: true,
    playlistId: id,
    title: meta.title || extractText_(old.title) || '再生リスト',
    author: extractText_(old.ownerText) || (owner ? extractText_(owner.title) : ''),
    items: items,
    continuation: findContinuation_(tab.content)
  };
}

async function getSubscriptionFeed(channelIds) {
  var ids = (channelIds || []).filter(function(id) { return /^UC[\w-]{22}$/.test(id); }).slice(0, 15);
  if (!ids.length) return { success: true, items: [] };
  var requests = ids.map(function(id) {
    return innertubeRequest_('browse', { browseId: id, params: 'EgZ2aWRlb3PyBgQKAjoA' });
  });
  var lists = (await fetchAll_(requests)).map(function(resp) {
    if (resp.getResponseCode() !== 200) return [];
    var data = JSON.parse(resp.getContentText());
    var meta = (data.metadata && data.metadata.channelMetadataRenderer) || {};
    return parseVideoList_(data.contents).slice(0, 6).map(function(v) {
      v.author = v.author || meta.title || '';
      v.channelId = v.channelId || meta.externalId || '';
      return v;
    });
  });
  return { success: true, items: interleave_(lists, 90) };
}

function parseUrl_(fmt) {
  return fmt.url || '';
}

function innertubeRequest_(endpoint, payload) {
  var body = { context: { client: { clientName: 'WEB', clientVersion: '2.20260708.00.00', hl: 'ja', gl: 'JP' } } };
  Object.keys(payload).forEach(function(k) { body[k] = payload[k]; });
  return {
    url: 'https://youtubei.googleapis.com/youtubei/v1/' + endpoint + '?prettyPrint=false',
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
  };
}

async function fetchInnertube_(endpoint, payload) {
  try {
    var request = innertubeRequest_(endpoint, payload);
    var url = request.url;
    delete request.url;
    var resp = await httpFetch_(url, request);
    if (resp.getResponseCode() === 200) return JSON.parse(resp.getContentText());
    console.warn(endpoint + ' HTTP ' + resp.getResponseCode());
  } catch (e) {
    console.warn(endpoint + ' ' + e);
  }
  return null;
}

function putCache_(cache, key, value, seconds) {
  try {
    cache.put(key, JSON.stringify(value), seconds);
  } catch (e) {
    console.warn(String(e));
  }
}

function isVideoId_(value) {
  return /^[\w-]{11}$/.test(String(value || ''));
}

async function videoExists_(videoId) {
  try {
    var resp = await httpFetch_(
      'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId),
      { muteHttpExceptions: true }
    );
    var code = resp.getResponseCode();
    return code === 200 || code === 401 || code === 403;
  } catch (e) {
    return false;
  }
}

function parseYouTubeUrl_(text) {
  var value = String(text || '').trim();
  if (/^@[^\s\/?#]+$/.test(value)) return { channel: value };
  if (/^(PL|UU|FL|OLAK5uy_)[\w-]{10,}$/.test(value)) return { playlistId: value };

  var m = value.match(/^(?:https?:\/\/)?(?:www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com|youtubeeducation\.com)\/(\S*)$/i);
  if (!m) return null;
  var host = m[1].toLowerCase();
  var path = m[2];
  var list = (path.match(/[?&]list=([\w-]+)/) || [])[1] || '';
  var video = host === 'youtu.be'
    ? path.match(/^([\w-]{11})(?![\w-])/)
    : path.match(/^(?:watch\/?\?(?:[^#]*&)?v=|shorts\/|live\/|embed\/|v\/)([\w-]{11})(?![\w-])/);
  if (video) return { videoId: video[1], playlistId: list };
  if (list) return { playlistId: list };
  var channel = path.match(/^(@[^\/?#]+|(?:channel|c|user)\/[^\/?#]+)/);
  if (channel) return { channel: channel[1] };
  return null;
}

async function resolveChannelId_(ref) {
  var value = String(ref || '').trim().replace(/^https?:\/\/(?:www\.|m\.)?youtube\.com\//i, '').replace(/^channel\//, '');
  if (/^UC[\w-]{22}$/.test(value)) return value;
  if (!value) return '';
  var data = await fetchInnertube_('navigation/resolve_url', { url: 'https://www.youtube.com/' + value });
  var id = browseId_(data && data.endpoint);
  return /^UC[\w-]{22}$/.test(id) ? id : '';
}

function channelTabs_(data) {
  var root = data && data.contents && data.contents.twoColumnBrowseResultsRenderer;
  return ((root && root.tabs) || []).map(function(t) { return t.tabRenderer; }).filter(function(t) { return t && t.endpoint; });
}

function tabKey_(tab) {
  var meta = tab.endpoint.commandMetadata && tab.endpoint.commandMetadata.webCommandMetadata;
  var m = String((meta && meta.url) || '').match(/\/(videos|shorts|streams|playlists|posts|community)(?:\?|$)/);
  if (!m) return '';
  return m[1] === 'community' ? 'posts' : m[1];
}

function alertText_(data) {
  var alert = data && findAll_(data.alerts, 'alertRenderer')[0];
  return alert ? extractText_(alert.text) : '';
}

function findAll_(node, key, out, depth) {
  out = out || [];
  depth = depth || 0;
  if (!node || typeof node !== 'object' || depth > 60) return out;
  Object.keys(node).forEach(function(k) {
    if (k === key && node[k]) out.push(node[k]);
    else findAll_(node[k], key, out, depth + 1);
  });
  return out;
}

function extractText_(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (obj.simpleText) return obj.simpleText;
  if (typeof obj.content === 'string') return obj.content;
  if (obj.runs) return obj.runs.map(function(r) { return r.text || ''; }).join('');
  return '';
}

function thumbUrl_(obj) {
  var list = obj && (obj.thumbnails || obj.sources);
  if (!list || !list.length) return '';
  var url = list[list.length - 1].url || '';
  return url.indexOf('//') === 0 ? 'https:' + url : url;
}

function browseId_(endpoint) {
  return (endpoint && endpoint.browseEndpoint && endpoint.browseEndpoint.browseId) || '';
}

function findContinuation_(node) {
  var items = findAll_(node, 'continuationItemRenderer').concat(findAll_(node, 'continuationItemViewModel'));
  var token = '';
  items.forEach(function(item) {
    var command = findAll_(item, 'continuationCommand')[0];
    if (!command) return;
    if (command.token) token = command.token;
    else if (command.innertubeCommand && command.innertubeCommand.continuationCommand) token = command.innertubeCommand.continuationCommand.token;
  });
  return token;
}

function walk_(node, visit, depth) {
  if (!node || typeof node !== 'object' || depth > 60) return;
  if (visit(node)) return;
  Object.keys(node).forEach(function(k) {
    if (k !== 'responseContext' && k !== 'topbar' && k !== 'frameworkUpdates' && k !== 'sidebar' && k !== 'header') {
      walk_(node[k], visit, depth + 1);
    }
  });
}

function parsePage_(root) {
  return {
    items: parseVideoList_(root),
    channels: parseChannels_(root),
    playlists: parsePlaylists_(root),
    posts: parsePosts_(root),
    continuation: findContinuation_(root)
  };
}

function parseVideoList_(root, keepDuplicates) {
  var list = [];
  var seen = {};

  function add(item) {
    if (!item || !item.videoId || !item.title) return;
    if (seen[item.videoId] && !keepDuplicates) return;
    seen[item.videoId] = true;
    item.thumbnail = item.thumbnail || 'https://i.ytimg.com/vi/' + item.videoId + '/hqdefault.jpg';
    list.push(item);
  }

  walk_(root, function(node) {
    if (node.backstagePostRenderer || node.sharedPostRenderer) return true;
    var vr = node.videoRenderer || node.gridVideoRenderer || node.compactVideoRenderer ||
      node.playlistVideoRenderer || node.playlistPanelVideoRenderer;
    if (vr) {
      if (vr.isPlayable === false) return true;
      var byline = vr.ownerText || vr.longBylineText || vr.shortBylineText;
      var first = byline && byline.runs && byline.runs[0];
      var info = extractText_(vr.videoInfo).split(' • ');
      add({
        videoId: vr.videoId,
        title: extractText_(vr.title),
        author: extractText_(byline),
        channelId: first ? browseId_(first.navigationEndpoint) : '',
        viewCount: extractText_(vr.shortViewCountText) || extractText_(vr.viewCountText) || (info.length > 1 ? info[0] : ''),
        publishedText: extractText_(vr.publishedTimeText) || (info.length > 1 ? info[1] : ''),
        duration: extractText_(vr.lengthText)
      });
      return true;
    }
    if (node.lockupViewModel) {
      if (node.lockupViewModel.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') add(parseLockup_(node.lockupViewModel));
      return true;
    }
    var short = node.shortsLockupViewModel;
    if (short) {
      var tap = findAll_(short.onTap, 'reelWatchEndpoint')[0] || {};
      var overlay = short.overlayMetadata || {};
      add({
        videoId: tap.videoId,
        title: extractText_(overlay.primaryText) || short.accessibilityText || 'ショート動画',
        viewCount: extractText_(overlay.secondaryText),
        thumbnail: thumbUrl_(findAll_(short.thumbnailViewModel, 'image')[0]) || thumbUrl_(short.thumbnail) || thumbUrl_(tap.thumbnail),
        isShort: true
      });
      return true;
    }
    var reel = node.reelItemRenderer;
    if (reel) {
      add({
        videoId: reel.videoId,
        title: extractText_(reel.headline),
        viewCount: extractText_(reel.viewCountText),
        isShort: true
      });
      return true;
    }
    return false;
  }, 0);
  return list;
}

function parseLockup_(lockup) {
  var meta = (lockup.metadata && lockup.metadata.lockupMetadataViewModel) || {};
  var rows = (meta.metadata && meta.metadata.contentMetadataViewModel && meta.metadata.contentMetadataViewModel.metadataRows) || [];
  var channelId = '';
  findAll_(meta, 'browseEndpoint').forEach(function(e) {
    if (!channelId && /^UC/.test(e.browseId || '')) channelId = e.browseId;
  });
  var lines = rows.map(function(row) {
    return (row.metadataParts || []).map(function(p) { return extractText_(p.text); }).filter(Boolean);
  }).filter(function(line) { return line.length; });
  var author = lines.length > 1 ? lines.shift()[0] : '';
  var stats = lines[0] || [];
  var badge = findAll_(lockup.contentImage, 'thumbnailBadgeViewModel').map(function(b) { return b.text || ''; })
    .filter(function(t) { return /\d/.test(t); })[0] || '';
  return {
    videoId: lockup.contentId,
    title: extractText_(meta.title),
    author: author,
    channelId: channelId,
    viewCount: stats[0] || '',
    publishedText: stats[1] || '',
    duration: badge
  };
}

function parsePlaylists_(root) {
  var out = [];
  var seen = {};

  function add(id, title, count, thumbnail, videoId) {
    if (!id || !title || seen[id]) return;
    seen[id] = true;
    out.push({
      playlistId: id,
      title: title,
      count: count || '',
      thumbnail: thumbnail || (videoId ? 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg' : '')
    });
  }

  walk_(root, function(node) {
    if (node.backstagePostRenderer || node.sharedPostRenderer) return true;
    var pr = node.playlistRenderer || node.gridPlaylistRenderer;
    if (pr) {
      add(pr.playlistId, extractText_(pr.title), extractText_(pr.videoCountText) || (pr.videoCount ? pr.videoCount + '本' : ''),
        thumbUrl_(pr.thumbnail || (pr.thumbnails && pr.thumbnails[0])));
      return true;
    }
    var lockup = node.lockupViewModel;
    if (!lockup) return false;
    if (/_(PLAYLIST|PODCAST|COURSE|ALBUM)$/.test(lockup.contentType || '')) {
      var parsed = parseLockup_(lockup);
      add(lockup.contentId, parsed.title, parsed.duration, thumbUrl_(findAll_(lockup.contentImage, 'image')[0]));
    }
    return true;
  }, 0);
  return out;
}

function parseChannels_(root) {
  return findAll_(root, 'channelRenderer').map(function(c) {
    return {
      channelId: c.channelId,
      title: extractText_(c.title),
      thumbnail: thumbUrl_(c.thumbnail),
      note: [extractText_(c.subscriberCountText), extractText_(c.videoCountText)].filter(Boolean).join(' • ')
    };
  });
}

function parsePosts_(root) {
  var posts = [];
  findAll_(root, 'backstagePostThreadRenderer').forEach(function(thread) {
    var post = thread.post || {};
    var shared = post.sharedPostRenderer;
    var p = post.backstagePostRenderer ||
      (shared && shared.originalPost && shared.originalPost.backstagePostRenderer);
    if (!p) return;
    var attachment = p.backstageAttachment || {};
    var images = [];
    findAll_(attachment, 'backstageImageRenderer').forEach(function(r) {
      var url = thumbUrl_(r.image);
      if (url) images.push(url);
    });
    var poll = attachment.pollRenderer || (attachment.quizRenderer);
    var video = attachment.videoRenderer ? parseVideoList_({ videoRenderer: attachment.videoRenderer })[0] : null;
    var playlist = attachment.playlistRenderer ? parsePlaylists_({ playlistRenderer: attachment.playlistRenderer })[0] : null;
    var reply = p.actionButtons && findAll_(p.actionButtons, 'replyButton')[0];
    posts.push({
      postId: p.postId || '',
      author: extractText_(p.authorText),
      avatar: thumbUrl_(p.authorThumbnail),
      published: extractText_(p.publishedTimeText),
      sharedBy: shared ? extractText_(shared.displayName) : '',
      sharedText: shared ? extractText_(shared.content) : '',
      text: extractText_(p.contentText),
      likes: extractText_(p.voteCount),
      comments: reply && reply.buttonRenderer ? extractText_(reply.buttonRenderer.text) : '',
      images: images,
      video: video || null,
      playlist: playlist || null,
      poll: poll ? (poll.choices || []).map(function(c) { return extractText_(c.text); }) : []
    });
  });
  return posts;
}

function parseComments_(data) {
  var entities = {};
  var order = [];
  var mutations = (data.frameworkUpdates && data.frameworkUpdates.entityBatchUpdate && data.frameworkUpdates.entityBatchUpdate.mutations) || [];
  mutations.forEach(function(m) {
    var p = m.payload && m.payload.commentEntityPayload;
    if (!p || !p.properties) return;
    var author = p.author || {};
    var toolbar = p.toolbar || {};
    entities[p.properties.commentId] = {
      author: author.displayName || '',
      avatar: author.avatarThumbnailUrl || '',
      isCreator: !!author.isCreator,
      text: extractText_(p.properties.content),
      published: p.properties.publishedTime || '',
      likes: String(toolbar.likeCountNotliked || '').trim(),
      replies: String(toolbar.replyCount || '')
    };
    order.push(p.properties.commentId);
  });

  var comments = [];
  var next = '';
  var threads = 0;
  (data.onResponseReceivedEndpoints || []).forEach(function(endpoint) {
    var command = endpoint.reloadContinuationItemsCommand || endpoint.appendContinuationItemsAction || {};
    (command.continuationItems || []).forEach(function(item) {
      if (item.continuationItemRenderer) {
        next = findContinuation_({ continuationItemRenderer: item.continuationItemRenderer });
        return;
      }
      var thread = item.commentThreadRenderer;
      if (!thread) return;
      threads++;
      var view = findAll_(thread, 'commentViewModel')[0];
      if (view && view.commentViewModel) view = view.commentViewModel;
      if (view && entities[view.commentId]) {
        comments.push(entities[view.commentId]);
        return;
      }
      var old = thread.comment && thread.comment.commentRenderer;
      if (!old) return;
      comments.push({
        author: extractText_(old.authorText),
        avatar: thumbUrl_(old.authorThumbnail),
        isCreator: !!old.authorIsChannelOwner,
        text: extractText_(old.contentText),
        published: extractText_(old.publishedTimeText),
        likes: extractText_(old.voteCount),
        replies: String(old.replyCount || '')
      });
    });
  });
  if (!threads) comments = order.map(function(id) { return entities[id]; });
  return { success: true, comments: comments, next: next };
}

function interleave_(lists, limit) {
  limit = limit || 40;
  var out = [];
  var seen = {};
  for (var i = 0; out.length < limit; i++) {
    var added = false;
    for (var j = 0; j < lists.length && out.length < limit; j++) {
      var item = lists[j][i];
      if (!item) continue;
      added = true;
      if (seen[item.videoId]) continue;
      seen[item.videoId] = true;
      out.push(item);
    }
    if (!added) break;
  }
  return out;
}

function fmtCount_(num) {
  if (!num && num !== 0) return '';
  var n = typeof num === 'string' ? parseInt(num.replace(/,/g, ''), 10) : num;
  if (isNaN(n)) return String(num);
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '億';
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  if (n >= 1000) return n.toLocaleString('ja-JP');
  return String(n);
}

function getPresetVideos_() {
  return [
    { videoId:'mAKsZ26SabQ', title:'YOASOBI「アイドル」Official Music Video', thumbnail:'https://i.ytimg.com/vi/mAKsZ26SabQ/hqdefault.jpg', publishedText:'公式MV', viewCount:'5.2億回', author:'Ayase / YOASOBI' },
    { videoId:'Qp3b-RXtz4w', title:'Ado「唱」', thumbnail:'https://i.ytimg.com/vi/Qp3b-RXtz4w/hqdefault.jpg', publishedText:'公式MV', viewCount:'1.9億回', author:'Ado' },
    { videoId:'OskXF3s0UT8', title:'Creepy Nuts - Bling-Bang-Bang-Born', thumbnail:'https://i.ytimg.com/vi/OskXF3s0UT8/hqdefault.jpg', publishedText:'公式MV', viewCount:'2.1億回', author:'Creepy Nuts' },
    { videoId:'TQ8WlA2GXbk', title:'Official髭男dism - Subtitle', thumbnail:'https://i.ytimg.com/vi/TQ8WlA2GXbk/hqdefault.jpg', publishedText:'公式MV', viewCount:'1.8億回', author:'Official髭男dism' },
    { videoId:'9qARM4bS51Q', title:'Vaundy - 怪獣の花唄', thumbnail:'https://i.ytimg.com/vi/9qARM4bS51Q/hqdefault.jpg', publishedText:'公式MV', viewCount:'1.4億回', author:'Vaundy' },
    { videoId:'1k8raWV9524', title:'米津玄師 - さよーならまたいつか！', thumbnail:'https://i.ytimg.com/vi/1k8raWV9524/hqdefault.jpg', publishedText:'公式MV', viewCount:'6200万回', author:'米津玄師' }
  ];
}

module.exports = {
  getVideoInfo,
  getVideoStreams,
  searchVideos,
  getMore,
  getTrendingVideos,
  getShortsFeed,
  getWatchPage,
  getComments,
  getChannel,
  getChannelTab,
  getPlaylist,
  getSubscriptionFeed
};
