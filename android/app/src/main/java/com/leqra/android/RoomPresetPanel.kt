package com.leqra.android

import android.content.Context
import android.text.Editable
import android.text.TextWatcher
import com.leqra.android.NativeStyle.add
import com.leqra.android.NativeStyle.button
import com.leqra.android.NativeStyle.column
import com.leqra.android.NativeStyle.field
import com.leqra.android.NativeStyle.label
import com.leqra.android.NativeStyle.row
import com.leqra.android.NativeStyle.weighted

internal fun roomPresetPanel(context: Context, session: GameSession, onLoaded: () -> Unit) =
    column(context, 16).apply {
        add(label(context, "房间预设", 24f, NativeStyle.accent, bold = true))
        add(
            label(
                context,
                "保存房间规则和机器人阵容，方便下次对战。",
                12f,
                NativeStyle.soft,
            ),
        )
        val name = field(context, "", "预设名称", RoomPreset.maxNameLength)
        add(name)
        val saved = column(context)
        fun showSavedPresets() {
            saved.removeAllViews()
            session.presets.forEach { preset ->
                saved.add(
                    row(context).apply {
                        weighted(label(context, preset.name, 13f))
                        add(
                            button(
                                    context,
                                    "加载",
                                    {
                                        if (session.loadPreset(preset)) onLoaded()
                                    },
                                )
                                .apply {
                                    isEnabled = session.canLoadPreset
                                    alpha = if (isEnabled) 1f else .45f
                                    contentDescription = "加载 ${preset.name}"
                                },
                            width = 70,
                            gap = 0,
                        )
                    },
                )
            }
        }
        val save =
            button(
                    context,
                    "保存房间",
                    {
                        if (session.savePreset(name.text.toString())) {
                            name.text.clear()
                            showSavedPresets()
                        }
                    },
                )
                .apply {
                    background =
                        NativeStyle.background(context, NativeStyle.accent, 6, NativeStyle.accent)
                    setTextColor(NativeStyle.page)
                }
        fun updateSave() {
            save.isEnabled = session.isHost && name.text.isNotBlank()
            save.alpha = if (save.isEnabled) 1f else .45f
        }
        name.addTextChangedListener(
            object : TextWatcher {
                override fun beforeTextChanged(
                    value: CharSequence?,
                    start: Int,
                    count: Int,
                    after: Int,
                ) = Unit

                override fun onTextChanged(
                    value: CharSequence?,
                    start: Int,
                    before: Int,
                    count: Int,
                ) = updateSave()

                override fun afterTextChanged(value: Editable?) = Unit
            },
        )
        updateSave()
        add(save)
        add(saved, gap = 0)
        showSavedPresets()
    }
