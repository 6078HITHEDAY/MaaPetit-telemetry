import { useCallback } from 'react';
import type { ShapeEditing } from '../../canvas';
import { allRegionKeys, isTargetLocked } from '../../draft';
import type { WorkbenchState } from '../../session';
import type { LabelState, ShapeTarget } from '../../types';

/** Tool selection + region-list callbacks. */
export function useToolSwitch({
  state,
  draft,
  allHidden,
  lockedKeys,
  lockedByOther,
  editing,
}: {
  state: WorkbenchState;
  draft: LabelState;
  allHidden: boolean;
  lockedKeys: Set<string>;
  lockedByOther: boolean;
  editing: Pick<ShapeEditing, 'openPickerForShape'>;
}) {
  const {
    setTool,
    setHoverTarget,
    setHoverHandle,
    setHoverVertex,
    setHoverEdge,
    setTwoClickAnchor,
    setDrawingPoly,
    setSelectedTarget,
    setHiddenKeys,
    setLockedKeys,
  } = state;

  const clearHover = useCallback(() => {
    setHoverTarget(null);
    setHoverHandle(null);
    setHoverVertex(null);
    setHoverEdge(null);
  }, [setHoverEdge, setHoverHandle, setHoverTarget, setHoverVertex]);

  const onSelectDrawTool = useCallback(() => {
    setTool('draw');
    clearHover();
  }, [clearHover, setTool]);

  const onSelectEditTool = useCallback(() => {
    setTool('edit');
    setTwoClickAnchor(null);
    setDrawingPoly([]);
    setHoverEdge(null);
  }, [setDrawingPoly, setHoverEdge, setTool, setTwoClickAnchor]);

  const toggleHideAll = useCallback(() => {
    if (allHidden) {
      setHiddenKeys(new Set());
    } else {
      setHiddenKeys(new Set(allRegionKeys(draft)));
    }
  }, [allHidden, draft, setHiddenKeys]);

  const toggleHidden = useCallback(
    (key: string) => {
      setHiddenKeys((s) => {
        const next = new Set(s);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [setHiddenKeys],
  );

  const toggleLocked = useCallback(
    (key: string) => {
      setLockedKeys((s) => {
        const next = new Set(s);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [setLockedKeys],
  );

  const selectShapeRow = useCallback(
    (target: ShapeTarget) => {
      if (!lockedByOther) setTool('edit');
      setSelectedTarget(target);
    },
    [lockedByOther, setSelectedTarget, setTool],
  );

  const openShapePickerFromList = useCallback(
    (target: ShapeTarget, clientX: number, clientY: number, canEditActions: boolean) => {
      if (lockedByOther || isTargetLocked(target, lockedKeys)) return;
      setTool('edit');
      setSelectedTarget(target);
      editing.openPickerForShape(target, clientX, clientY, false, canEditActions);
    },
    [editing, lockedByOther, lockedKeys, setSelectedTarget, setTool],
  );

  return {
    onSelectDrawTool,
    onSelectEditTool,
    toggleHideAll,
    toggleHidden,
    toggleLocked,
    selectShapeRow,
    openShapePickerFromList,
  };
}

export type ToolSwitchBindings = ReturnType<typeof useToolSwitch>;
