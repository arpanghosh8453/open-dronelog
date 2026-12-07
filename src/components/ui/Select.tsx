/**
 * Custom themed Select dropdown that works properly in both dark and light themes.
 * Supports filtering by typing — text is discarded on blur if no match is selected.
 */

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  className?: string;
  listMaxHeight?: string;
  id?: string;
  disabled?: boolean;
}

export function Select({ value, onChange, options, className = '', listMaxHeight = 'max-h-48', id, disabled }: SelectProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectedLabel = options.find((o) => o.value === value)?.label ?? value;

  const close = useCallback(() => {
    setIsOpen(false);
    setSearch('');
    setHighlightedIndex(-1);
  }, []);
  const select = useCallback((value: string) => {
    onChange(value);
    close();
    triggerRef.current?.focus({ preventScroll: true });
  }, [onChange, close]);

  // Filtered options based on search term
  const filteredOptions = useMemo(() => {
    if (!search.trim()) return options;
    const lower = search.toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(lower));
  }, [options, search]);

  // Close on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        close();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen, close]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [isOpen, close]);

  // Focus input when opening & scroll selected into view
  useEffect(() => {
    if (isOpen) {
      // Small delay to let the DOM render
      const frame = requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
        // Set initial highlighted index to current value
        const currentIdx = filteredOptions.findIndex(o => o.value === value);
        setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [isOpen]);

  // Reset highlighted index when filtered options change
  useEffect(() => {
    if (isOpen && filteredOptions.length > 0) {
      setHighlightedIndex(0);
    }
  }, [filteredOptions.length, isOpen]);

  // Scroll highlighted item into view
  useEffect(() => {
    if (isOpen && highlightedIndex >= 0 && listRef.current) {
      const list = listRef.current;
      const item = list.querySelectorAll('[data-option]')[highlightedIndex];
      if (item) {
        const bounds = list.getBoundingClientRect();
        const option = item.getBoundingClientRect();
        if (option.top < bounds.top) list.scrollTop += option.top - bounds.top;
        else if (option.bottom > bounds.bottom) list.scrollTop += option.bottom - bounds.bottom;
      }
    }
  }, [highlightedIndex, isOpen]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!isOpen) return;
    
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setHighlightedIndex(prev => 
          prev < filteredOptions.length - 1 ? prev + 1 : 0
        );
        break;
      case 'ArrowUp':
        e.preventDefault();
        setHighlightedIndex(prev => 
          prev > 0 ? prev - 1 : filteredOptions.length - 1
        );
        break;
      case 'Enter':
        e.preventDefault();
        if (highlightedIndex >= 0 && filteredOptions[highlightedIndex]) {
          select(filteredOptions[highlightedIndex].value);
        }
        break;
      case 'Escape':
        e.preventDefault();
        close();
        break;
    }
  }, [isOpen, highlightedIndex, filteredOptions, select, close]);

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {/* Trigger button */}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((o) => !o)}
        className="themed-select-trigger w-full text-left flex items-center justify-between"
      >
        <span className="truncate">{selectedLabel}</span>
        <svg
          className={`w-3.5 h-3.5 ml-1 flex-shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <polyline points="6 9 12 15 18 9" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {/* Dropdown */}
      {isOpen && (
        <div className="absolute z-50 mt-1 w-full rounded-lg border shadow-xl themed-select-dropdown">
          {/* Search input */}
          <div className="px-2 py-1.5 border-b border-gray-700/50">
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={handleKeyDown}
              aria-label={t('chat.filterOptions')}
              placeholder={t('chat.filterOptions')}
              className="w-full bg-transparent text-sm text-gray-200 placeholder-gray-500 outline-none"
            />
          </div>
          {/* Options list */}
          <div ref={listRef} className={`${listMaxHeight} overflow-y-scroll`}>
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-xs text-gray-500 italic">{t('chat.noOptions')}</div>
            ) : (
              filteredOptions.map((opt, index) => (
                <div
                  key={opt.value}
                  data-option
                  data-active={opt.value === value}
                  onClick={() => select(opt.value)}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  className={`themed-select-option cursor-pointer px-3 py-1.5 text-sm truncate
                    ${opt.value === value ? 'font-medium' : ''}
                    ${index === highlightedIndex ? 'bg-drone-primary/20' : ''}`}
                >
                  {opt.label}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
