import React from 'react';
import { FILE_TYPE_ACCENTS } from '../lib/exportThemes';

interface FileTypeIconProps {
  name: string;
  size?: number;
  className?: string;
}

/**
 * Direct, glanceable macOS-grade file type icon (0.1s recognition without clutter).
 * Replaces generic monochrome outlines with crisp tinted document badges.
 */
export const FileTypeIcon: React.FC<FileTypeIconProps> = ({
  name,
  size = 15,
  className = '',
}) => {
  const ext = (name.split('.').pop() || '').toLowerCase();

  let badge = '';
  let accent: string = FILE_TYPE_ACCENTS.default;
  let tint = 'rgba(100, 116, 139, 0.12)';

  if (ext === 'pdf') {
    badge = 'PDF';
    accent = FILE_TYPE_ACCENTS.pdf;
    tint = 'rgba(194, 65, 54, 0.12)';
  } else if (ext === 'doc' || ext === 'docx') {
    badge = 'W';
    accent = FILE_TYPE_ACCENTS.word;
    tint = 'rgba(37, 99, 168, 0.12)';
  } else if (ext === 'xls' || ext === 'xlsx' || ext === 'csv') {
    badge = 'X';
    accent = FILE_TYPE_ACCENTS.excel;
    tint = 'rgba(30, 126, 76, 0.12)';
  } else if (['jpg', 'jpeg', 'png', 'heic', 'webp', 'gif'].includes(ext)) {
    badge = 'IMG';
    accent = FILE_TYPE_ACCENTS.image;
    tint = 'rgba(126, 87, 194, 0.13)';
  } else if (['mp3', 'm4a', 'wav', 'aac', 'mp4', 'mov'].includes(ext)) {
    badge = 'AV';
    accent = FILE_TYPE_ACCENTS.av;
    tint = 'rgba(194, 120, 3, 0.13)';
  } else if (ext === 'md' || ext === 'markdown') {
    badge = 'MD';
    accent = FILE_TYPE_ACCENTS.markdown;
    tint = 'rgba(31, 92, 88, 0.12)';
  } else if (ext === 'txt') {
    badge = 'TXT';
    accent = FILE_TYPE_ACCENTS.text;
    tint = 'rgba(90, 90, 95, 0.12)';
  } else if (['zip', 'rar', '7z'].includes(ext)) {
    badge = 'ZIP';
    accent = FILE_TYPE_ACCENTS.ppt;
    tint = 'rgba(140, 98, 57, 0.13)';
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      {/* Crisp document silhouette */}
      <path
        d="M3.5 2.5C3.5 1.95 3.95 1.5 4.5 1.5H10.7L14.5 5.3V15.5C14.5 16.05 14.05 16.5 13.5 16.5H4.5C3.95 16.5 3.5 16.05 3.5 15.5V2.5Z"
        fill={tint}
        stroke={accent}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Folded corner */}
      <path
        d="M10.5 1.6V5.5H14.4"
        stroke={accent}
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      {/* Bottom type strip or text lines */}
      {badge ? (
        <>
          <rect
            x="2.2"
            y="9.2"
            width="13.6"
            height="5.6"
            rx="1.6"
            fill={accent}
          />
          <text
            x="9"
            y="13.3"
            textAnchor="middle"
            fill={FILE_TYPE_ACCENTS.paperFill}
            fontSize={badge.length >= 3 ? '4.5' : '5.4'}
            fontWeight="700"
            fontFamily="-apple-system, BlinkMacSystemFont, sans-serif"
            letterSpacing="0.02em"
          >
            {badge}
          </text>
        </>
      ) : (
        <>
          <line x1="6" y1="8.5" x2="12" y2="8.5" stroke={accent} strokeWidth="1.1" strokeLinecap="round" />
          <line x1="6" y1="11.2" x2="11" y2="11.2" stroke={accent} strokeWidth="1.1" strokeLinecap="round" />
          <line x1="6" y1="13.8" x2="9.5" y2="13.8" stroke={accent} strokeWidth="1.1" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
};
