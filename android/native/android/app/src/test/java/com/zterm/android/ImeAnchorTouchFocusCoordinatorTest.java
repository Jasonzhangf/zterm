package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import com.zterm.android.ImeAnchorPlugin.TouchFocusRestoreCoordinator;
import com.zterm.android.ImeAnchorPlugin.TouchFocusRestoreCoordinator.Action;
import org.junit.Test;

public class ImeAnchorTouchFocusCoordinatorTest {
    @Test
    public void defersFocusRestoreDuringActiveTouchUntilTouchEnd() {
        TouchFocusRestoreCoordinator coordinator = new TouchFocusRestoreCoordinator();

        assertTrue(coordinator.onTouchDown());
        assertTrue(coordinator.isTouchGestureInProgress());
        assertEquals(Action.DEFER_UNTIL_TOUCH_END, coordinator.onAnchorFocusLost(true));
        assertTrue(coordinator.hasPendingRestoreAfterTouch());
        assertFalse(coordinator.canRestoreNow(true));

        assertEquals(Action.SCHEDULE_POST_TOUCH_RESTORE, coordinator.onTouchEnd(false));
        assertFalse(coordinator.isTouchGestureInProgress());
        assertFalse(coordinator.hasPendingRestoreAfterTouch());
        assertTrue(coordinator.canRestoreNow(true));
    }

    @Test
    public void cancelsPostTouchRestoreWhenNextTouchStarts() {
        TouchFocusRestoreCoordinator coordinator = new TouchFocusRestoreCoordinator();

        assertTrue(coordinator.onTouchDown());
        assertEquals(Action.DEFER_UNTIL_TOUCH_END, coordinator.onAnchorFocusLost(true));
        assertEquals(Action.SCHEDULE_POST_TOUCH_RESTORE, coordinator.onTouchEnd(false));

        assertTrue(coordinator.onTouchDown());
        assertTrue(coordinator.isTouchGestureInProgress());
        assertFalse(coordinator.canRestoreNow(true));
    }

    @Test
    public void clearsDeferredRestoreWhenAnchorIsDisabledOrEditorActivates() {
        TouchFocusRestoreCoordinator coordinator = new TouchFocusRestoreCoordinator();

        assertTrue(coordinator.onTouchDown());
        assertEquals(Action.DEFER_UNTIL_TOUCH_END, coordinator.onAnchorFocusLost(true));
        assertTrue(coordinator.onAnchorDisabled());
        assertFalse(coordinator.hasPendingRestoreAfterTouch());

        assertEquals(Action.NOOP, coordinator.onTouchEnd(false));
        assertFalse(coordinator.canRestoreNow(false));
    }

    @Test
    public void schedulesImmediateRestoreWhenFocusLostWhileIdle() {
        TouchFocusRestoreCoordinator coordinator = new TouchFocusRestoreCoordinator();

        assertFalse(coordinator.isTouchGestureInProgress());
        assertEquals(Action.SCHEDULE_IMMEDIATE_RESTORE, coordinator.onAnchorFocusLost(true));
        assertEquals(Action.NOOP, coordinator.onAnchorFocusLost(false));
        assertTrue(coordinator.canRestoreNow(true));
    }

    @Test
    public void defersDelayedShowRequestWhenTouchIsInProgress() {
        TouchFocusRestoreCoordinator coordinator = new TouchFocusRestoreCoordinator();

        assertFalse(coordinator.deferIfTouchInProgress());
        assertTrue(coordinator.onTouchDown());
        assertTrue(coordinator.deferIfTouchInProgress());
        assertTrue(coordinator.hasPendingRestoreAfterTouch());
        assertEquals(Action.SCHEDULE_POST_TOUCH_RESTORE, coordinator.onTouchEnd(false));
    }

    @Test
    public void restoresOnTouchEndIfAnchorStillNeedsFocusEvenWithoutPriorFocusLossCallback() {
        TouchFocusRestoreCoordinator coordinator = new TouchFocusRestoreCoordinator();

        assertTrue(coordinator.onTouchDown());
        assertEquals(Action.SCHEDULE_POST_TOUCH_RESTORE, coordinator.onTouchEnd(true));
    }
}
