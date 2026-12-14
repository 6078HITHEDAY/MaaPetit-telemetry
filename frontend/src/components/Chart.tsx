import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';

export function Chart({
  option,
  height = 280,
}: {
  option: echarts.EChartsOption;
  height?: number;
}) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const instRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    instRef.current = chart;

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.dispose();
      instRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!instRef.current) return;
    instRef.current.setOption(
      {
        textStyle: {
          fontFamily: '"Geist Variable", "Geist", -apple-system, sans-serif',
          color: '#6A6A6A',
          fontSize: 12,
        },
        color: ['#0071E3', '#181818', '#8E8E93', '#C7C7CC'],
        ...option,
      },
      { notMerge: true },
    );
  }, [option]);

  return <div ref={elRef} style={{ width: '100%', height }} />;
}
