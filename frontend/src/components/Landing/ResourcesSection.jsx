// frontend/src/components/Landing/ResourcesSection.jsx
// v1.6.0 — Visual upgrade. Preserves all external links and data.

import { useState } from 'react';
import { Play, FileText, BookOpen, ExternalLink } from 'lucide-react';
import { RESOURCES, PLACEHOLDER_MODE } from '../../data/resources';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'video', label: 'Videos' },
  { key: 'blog', label: 'Blog' },
  { key: 'guide', label: 'Guides' },
];

const TYPE_META = {
  video: { label: 'Video', Icon: Play, badgeClass: 'bg-primary-100 text-primary-700 dark:bg-primary-900/40 dark:text-gold-400' },
  blog: { label: 'Blog', Icon: FileText, badgeClass: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' },
  guide: { label: 'Guide', Icon: BookOpen, badgeClass: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
};

const CHANNEL_LINKS = {
  video: 'https://youtube.com/@CFOTECHNOLOGIES',
  blog: 'https://aicfotechnologies.substack.com',
  guide: 'https://drive.google.com/drive/folders/1_R-gkThoTaWf16h7i0SY27P9Dz6vbrtI?ths=true',
};

const formatDate = (iso) => {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '';
  }
};

function ResourceCard({ resource }) {
  const meta = TYPE_META[resource.type] || TYPE_META.blog;
  const { Icon } = meta;

  const targetUrl = CHANNEL_LINKS[resource.type];
  const isClickable = targetUrl && targetUrl !== '#';

  const Wrapper = isClickable ? 'a' : 'div';
  const wrapperProps = isClickable
    ? { href: targetUrl, target: '_blank', rel: 'noopener noreferrer' }
    : {};

  const getLinkText = () => {
    if (resource.type === 'video') return 'Visit Video Library';
    if (resource.type === 'guide') return 'Explore Guides';
    return 'Visit Blog';
  };

  return (
    <Wrapper
      {...wrapperProps}
      className={`card group flex flex-col overflow-hidden text-left p-0 transition-all duration-300 ${
        isClickable ? 'hover:shadow-float hover:-translate-y-1 cursor-pointer' : 'opacity-90'
      }`}
    >
      <div className="relative w-full aspect-video bg-gray-100 dark:bg-slate-700 flex items-center justify-center overflow-hidden">
        {resource.thumbnail ? (
          <img
            src={resource.thumbnail}
            alt={resource.title}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            loading="lazy"
          />
        ) : (
          <Icon className="w-12 h-12 text-gray-400 dark:text-gray-500" strokeWidth={1.5} />
        )}

        {resource.duration && (
          <span className="absolute bottom-2 right-2 px-2 py-0.5 text-xs font-bold text-white bg-black/70 rounded-md backdrop-blur-sm">
            {resource.duration}
          </span>
        )}

        {resource.isPlaceholder && (
          <span className="absolute top-2 left-2 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800 bg-amber-100 dark:bg-amber-900/50 dark:text-amber-200 rounded">
            Coming soon
          </span>
        )}
      </div>

      <div className="flex flex-col flex-1 p-6">
        <div className="flex items-center gap-2 mb-3">
          <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-md ${meta.badgeClass}`}>
            <Icon className="w-3.5 h-3.5" />
            {meta.label}
          </span>
          {resource.date && (
            <span className="text-xs font-medium text-gray-500 dark:text-gray-400">{formatDate(resource.date)}</span>
          )}
        </div>

        <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-2 leading-snug group-hover:text-primary-600 dark:group-hover:text-gold-400 transition-colors">
          {resource.title}
        </h3>

        <p className="text-sm text-gray-600 dark:text-gray-400 line-clamp-2 flex-1">
          {resource.description}
        </p>

        {isClickable && (
          <div className="mt-5 inline-flex items-center gap-1 text-sm font-bold text-primary-600 dark:text-gold-400 group-hover:gap-2 transition-all">
            {getLinkText()}
            <ExternalLink className="w-4 h-4" />
          </div>
        )}
      </div>
    </Wrapper>
  );
}

export default function ResourcesSection({ headingLevel = 'h2' }) {
  const [filter, setFilter] = useState('all');

  const Heading = headingLevel === 'h1' ? 'h1' : 'h2';

  const visible = filter === 'all'
    ? RESOURCES
    : RESOURCES.filter((r) => r.type === filter);

  return (
    <section id="resources" className="py-24 px-4 bg-white dark:bg-slate-800 transition-colors duration-300">
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-12 fade-in visible">
          <Heading className="text-display-md font-bold text-gray-900 dark:text-white mb-4">
            Business Resources &amp; Learning Centre
          </Heading>
          <p className="text-lg text-gray-600 dark:text-gray-400 max-w-2xl mx-auto">
            Explore practical videos, articles and guides on business management,
            financial analytics and smarter decision-making for African SMEs.
          </p>
        </div>

        <div className="flex justify-center mb-12 fade-in visible">
          <div className="inline-flex items-center gap-1 bg-gray-100 dark:bg-slate-900 rounded-full p-1 border border-gray-200 dark:border-slate-700">
            {FILTERS.map((f) => {
              const active = filter === f.key;
              const count = f.key === 'all'
                ? RESOURCES.length
                : RESOURCES.filter((r) => r.type === f.key).length;
              return (
                <button
                  key={f.key}
                  onClick={() => setFilter(f.key)}
                  className={`px-5 py-2 text-sm font-semibold rounded-full transition-all duration-300 ${
                    active
                      ? 'bg-white dark:bg-slate-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {f.label}
                  <span className={`ml-1.5 text-xs ${active ? 'text-primary-600 dark:text-gold-400' : 'opacity-60'}`}>{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        {visible.length === 0 ? (
          <p className="text-center text-gray-500 dark:text-gray-400 py-12">
            Nothing here yet — check back soon.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {visible.map((resource, i) => (
              <ResourceCard key={`${resource.type}-${i}`} resource={resource} />
            ))}
          </div>
        )}

        {PLACEHOLDER_MODE && (
          <div className="mt-12 text-center fade-in visible">
            <p className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-4">
              More content is on the way. Subscribe to be the first to know.
            </p>
            <a
              href="https://youtube.com/@CFOTECHNOLOGIES"
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary"
            >
              <Play className="w-4 h-4 mr-2" />
              Subscribe on YouTube
            </a>
          </div>
        )}
      </div>
    </section>
  );
}