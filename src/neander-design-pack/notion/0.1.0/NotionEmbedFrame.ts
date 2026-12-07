import {createElement} from 'react';

export function NotionEmbedFrame({embed}: {embed?: {src: string; title: string}}) {
  if (!embed) return null;
  return createElement('iframe', {
    src: embed.src,
    title: embed.title,
    sandbox: 'allow-scripts',
    allow: "camera 'none'; microphone 'none'; geolocation 'none'",
    loading: 'lazy',
  });
}
