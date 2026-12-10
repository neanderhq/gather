import {createElement} from 'react';

export function NotionEmbedFrame({embed}: {embed?: {src: string; title: string; sandbox?: string}}) {
  if (!embed) return null;
  const sandbox = embed.sandbox === undefined || embed.sandbox.replace(/[A-Z]/g, char => char.toLowerCase()).split(/[\t\n\f\r ]+/).includes('allow-scripts')
    ? 'allow-scripts' : '';
  return createElement('iframe', {
    key: sandbox,
    src: embed.src,
    title: embed.title,
    sandbox,
    allow: "camera 'none'; microphone 'none'; geolocation 'none'",
    loading: 'lazy',
  });
}
