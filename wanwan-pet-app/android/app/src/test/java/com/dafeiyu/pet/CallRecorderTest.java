package com.dafeiyu.pet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.RandomAccessFile;

public class CallRecorderTest {
    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void mixesUserAndAssistantIntoStereo16kPcm() throws Exception {
        CallRecorder recorder = new CallRecorder(folder.getRoot(), "rec-test-0001");
        short[] me = new short[1600];
        for (int i = 0; i < me.length; i++) me[i] = 1000;
        short[] her = new short[2400]; // 24kHz 的 100ms，应重采样为 1600 帧
        for (int i = 0; i < her.length; i++) her[i] = -2000;
        recorder.recordUser(me, me.length);
        recorder.beginAssistantTrack();
        recorder.recordAssistant(her, her.length, 24000);
        recorder.recordUser(me, me.length);
        recorder.finish();

        File wav = recorder.wavFile();
        assertTrue(wav.exists());
        assertEquals(44 + 3200 * 4, wav.length());
        try (RandomAccessFile raf = new RandomAccessFile(wav, "r")) {
            raf.seek(22);
            assertEquals(2, Short.reverseBytes(raf.readShort()));
            raf.seek(24);
            assertEquals(16000, Integer.reverseBytes(raf.readInt()));
            raf.seek(44);
            assertEquals(1000, Short.reverseBytes(raf.readShort()));
            assertEquals(0, Short.reverseBytes(raf.readShort())); // 前 100ms 她还没开始
        }
    }
}
