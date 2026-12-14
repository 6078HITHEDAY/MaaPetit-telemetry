import React from 'react';

export interface ColumnDef<T> {
  key: string;
  label: string;
  align?: 'left' | 'right';
  render: (row: T) => React.ReactNode;
}

export function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  onRowClick,
  emptyText = '暂无数据',
}: {
  caption: string;
  columns: Array<ColumnDef<T>>;
  rows: T[];
  rowKey: (row: T, index: number) => string | number;
  onRowClick?: (row: T) => void;
  emptyText?: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="py-12 text-center text-[14px] text-[var(--ink-muted)]">
        {emptyText}
      </div>
    );
  }

  return (
    <div className="mp-table-wrap" tabIndex={0} role="region" aria-label={caption}>
      <table className="mp-table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                style={{ textAlign: col.align === 'right' ? 'right' : 'left' }}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr
              key={rowKey(row, idx)}
              className={`intent-host ${onRowClick ? 'cursor-pointer' : ''}`}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {columns.map((col) => (
                <td
                  key={col.key}
                  data-label={col.label}
                  style={{ textAlign: col.align === 'right' ? 'right' : 'left' }}
                >
                  {col.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
