package com.dafeiyu.pet;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CallCommandsTest {
    @Test
    public void recognizesDirectHangupCommands() {
        assertTrue(CallCommands.isHangup("挂电话"));
        assertTrue(CallCommands.isHangup("你先挂电话吧"));
        assertTrue(CallCommands.isHangup("好了，可以挂断了"));
        assertTrue(CallCommands.isHangup("结束通话"));
        assertTrue(CallCommands.isHangup("那先挂了"));
        assertTrue(CallCommands.isHangup("好了，挂了吧"));
        assertTrue(CallCommands.isHangup("我挂了啊"));
        assertTrue(CallCommands.isHangup("拜拜"));
        assertTrue(CallCommands.isHangup("hang up"));
    }

    @Test
    public void rejectsKeepTalkingAndQuestions() {
        assertFalse(CallCommands.isHangup("别挂，我还想再聊一会儿"));
        assertFalse(CallCommands.isHangup("不要挂电话"));
        assertFalse(CallCommands.isHangup("等会儿再挂"));
        assertFalse(CallCommands.isHangup("再聊五分钟"));
        assertFalse(CallCommands.isHangup("你为什么要挂电话"));
        assertFalse(CallCommands.isHangup("我可以挂电话吗"));
        assertFalse(CallCommands.isHangup("她把电话挂了吗"));
        assertFalse(CallCommands.isHangup("我没说要挂电话"));
        assertFalse(CallCommands.isHangup("她刚才把电话挂了吗"));
    }

    @Test
    public void rejectsUnrelatedUsesOfGua() {
        assertFalse(CallCommands.isHangup("我今天在医院挂了号"));
        assertFalse(CallCommands.isHangup("游戏差点挂了"));
        assertFalse(CallCommands.isHangup("这件衣服挂在衣柜里"));
        assertFalse(CallCommands.isHangup("我先把画挂起来"));
        assertFalse(CallCommands.isHangup("今天天气不错"));
        assertFalse(CallCommands.isHangup(""));
        assertFalse(CallCommands.isHangup(null));
    }
}
