import {createElement} from 'react';

export function NotionEmbedFrame({embed}: {embed?: {src: string; title: string; sandbox?: string}}) {
  if (!embed) return null;
  return createElement('iframe', {
    src: embed.src,
    title: embed.title,
    sandbox: embed.sandbox === undefined || embed.sandbox.split(/\s+/).includes('allow-scripts')
      ? 'allow-scripts' : '',
    allow: "camera 'none'; microphone 'none'; geolocation 'none'",
    loading: 'lazy',
  });
}
