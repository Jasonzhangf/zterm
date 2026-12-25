
    use super::*;

    #[test]
    fn parses_truecolor_flags_and_persists_across_lines() {
        let mut style = AnsiStyleState::default();
        let line1 = parse_ansi_line_to_compact(
            "\x1b[48;2;33;59;73m\x1b[1;3;38;2;167;152;215mHello  ",
            10,
            &mut style,
        );
        assert_eq!(line1.t, "Hello  ");
        assert!(line1.w.is_empty());
        assert_eq!(
            line1.s,
            vec![(
                0,
                7,
                encode_truecolor(167, 152, 215),
                encode_truecolor(33, 59, 73),
                FLAG_BOLD | FLAG_ITALIC
            )]
        );

        let line2 = parse_ansi_line_to_compact("World\x1b[0m", 11, &mut style);
        assert_eq!(line2.t, "World");
        assert_eq!(
            line2.s,
            vec![(
                0,
                5,
                encode_truecolor(167, 152, 215),
                encode_truecolor(33, 59, 73),
                FLAG_BOLD | FLAG_ITALIC
            )]
        );
        assert_eq!(style, AnsiStyleState::default());
    }

    #[test]
    fn emits_double_width_for_cjk_and_aligns_style_columns() {
        let mut style = AnsiStyleState::default();
        let line = parse_ansi_line_to_compact(
            "你正在\x1b[38;5;196m对\x1b[7mA\x1b[0m  ",
            0,
            &mut style,
        );
        assert_eq!(line.t, "你正在对A");
        assert_eq!(line.w, vec![2, 2, 2, 2, 1]);
        assert_eq!(
            line.s,
            vec![
                (6, 8, 196, DEFAULT_TERMINAL_COLOR, 0),
                (8, 9, 196, DEFAULT_TERMINAL_COLOR, FLAG_REVERSE),
            ]
        );
    }

    #[test]
    fn strips_osc8_hyperlinks_and_supports_colon_truecolor() {
        let mut style = AnsiStyleState::default();
        let line = parse_ansi_line_to_compact(
            "\x1b[38:2::167:152:215m\x1b]8;;file:///tmp/test\x1b\\CREW\x1b]8;;\x1b\\\x1b[39m ok",
            3,
            &mut style,
        );
        assert_eq!(line.t, "CREW ok");
        assert_eq!(
            line.s,
            vec![(
                0,
                4,
                encode_truecolor(167, 152, 215),
                DEFAULT_TERMINAL_COLOR,
                0
            )]
        );
    }

